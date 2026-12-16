const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { spawnSync } = require('node:child_process')
const { record, recentEvent, events } = require('./codex-hook.cjs')
const { manageHooks } = require('./codex-hook-settings.cjs')

function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks test-'))
  t.after(() => fs.rmSync(root,{recursive:true,force:true}))
  return root
}

test('explicit install, reinstall and removal preserve other tools and backup; concurrent edits win', async t => {
  const home = temp(t)
  const file = path.join(home, 'hooks.json')
  const other = {type:'command',command:'other-agent-hook.cmd'}
  const config = {description:'local',hooks:{SessionStart:[{hooks:[other]}],Stop:[{hooks:[other]}],PreToolUse:[{matcher:'Bash',hooks:[other]}]}}
  const original = JSON.stringify(config)
  fs.writeFileSync(file, original)
  const run = (action,confirm=async()=>({response:1})) => manageHooks(confirm, path.join(home,'harness-sessions'), action, home, async()=>({file:process.execPath}))
  assert.equal((await run('status')).present,false)
  await run('install',async()=>({response:0}))
  assert.equal(fs.readFileSync(file,'utf8'),original)
  await run('install')
  const first = fs.readFileSync(file,'utf8')
  assert.equal((await run('status')).present,true)
  await run('install')
  assert.equal(fs.readFileSync(file,'utf8'),first)
  const {hooks} = JSON.parse(first)
  for(const name of events) {
    const ours = hooks[name].flatMap(g=>g.hooks).filter(h=>h.command.endsWith(' --hmck-session-status'))
    assert.equal(ours.length,1)
    assert.equal(ours[0].timeout,3)
  }
  assert.equal(hooks.PostToolUse[0].hooks[0].async,true)
  assert.equal(hooks.PreToolUse.at(-1).matcher,'^request_user_input$')
  const backup = fs.readdirSync(home).filter(n=>n.endsWith('.bak'))
  assert.ok(backup.some(n=>fs.readFileSync(path.join(home,n),'utf8')===original))
  await run('remove')
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),config)
  await assert.rejects(run('install',async()=>{fs.writeFileSync(file,'{');return {response:1}}),/确认期间/)
  await assert.rejects(run('install'),/解析/)
  assert.equal(fs.readFileSync(file,'utf8'),'{')
})

test('questions, permissions, parallel tools, interrupts and late events are isolated per turn',async t=>{
  const dir=temp(t), id=randomUUID(), turn_id=randomUUID()
  const send=(name,extra={})=>record({session_id:id,turn_id,hook_event_name:name,tool_input:{secret:'private'},...extra},dir)
  const state=async()=> (await recentEvent(id,dir)).live
  await send('UserPromptSubmit')
  await send('PermissionRequest')
  assert.equal(await state(),'waiting')
  await send('PostToolUse')
  assert.equal(await state(),'working')
  await send('PreToolUse',{tool_name:'request_user_input'})
  await send('PostToolUse',{tool_name:'Bash'})
  assert.equal(await state(),'waiting')
  await send('PostToolUse',{tool_name:'request_user_input'})
  assert.equal(await state(),'working')
  await Promise.all([send('PostToolUse'),send('Interrupt'),send('PostToolUse')])
  assert.equal(await state(),'stopped')
  await send('PermissionRequest')
  assert.equal(await state(),'stopped')
  await send('UserPromptSubmit',{turn_id:randomUUID()})
  await send('Stop')
  await send('PermissionRequest')
  assert.equal(await state(),'working')
  assert.ok(!fs.readFileSync(path.join(dir,id+'.json'),'utf8').includes('private'))
})

test('standalone hook never returns decisions or private payloads on stdout or stderr',t=>{
  const dir=temp(t)
  const input=JSON.stringify({session_id:randomUUID(),turn_id:randomUUID(),hook_event_name:'PermissionRequest',tool_input:{secret:'private'}})
  for(const body of [input,'{','x'.repeat(1100000)]) {
    const result=spawnSync(process.execPath,[require.resolve('./codex-hook.cjs')],{
      env:{...process.env,LOCALAPPDATA:dir},input:body,encoding:'utf8',windowsHide:true,timeout:3000
    })
    assert.equal(result.status,0)
    assert.equal(result.stdout+result.stderr,'')
  }
})

test('desktop registration is silent and idempotent, respects opt-out and reads native trust metadata',async t=>{
  const home=temp(t),dir=path.join(home,'config'),file=path.join(home,'hooks.json')
  const run=action=>manageHooks(async()=>{assert.notEqual(action,'ensure');return {response:1}},dir,action,home,async()=>({file:process.execPath}))
  assert.ok((await run('ensure')).changed)
  assert.ok(!(await run('ensure')).changed)
  const {describeHooks}=require('./codex-hook-settings.cjs')
  const rows=Object.entries(JSON.parse(fs.readFileSync(file)).hooks).map(([eventName,groups])=>({
    ...groups[0].hooks[0],handlerType:'command',eventName,enabled:true,sourcePath:file,trustStatus:'untrusted'
  }))
  assert.match(describeHooks(rows,file),/待在/)
  rows[0].trustStatus='trusted'
  assert.match(describeHooks(rows,file),/1\/6/)
  rows.forEach(r=>r.trustStatus='trusted')
  assert.match(describeHooks(rows,file),/已启用/)
  rows.forEach(r=>r.enabled=false)
  assert.match(describeHooks(rows,file),/禁用/)
  rows[1].trustStatus='modified'
  assert.match(describeHooks(rows,file),/重新审核/)
  await run('remove')
  assert.equal((await run('ensure')).present,false)
})
