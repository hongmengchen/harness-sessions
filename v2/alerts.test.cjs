const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const os=require('node:os')
const {randomUUID}=require('node:crypto')
const {DatabaseSync}=require('node:sqlite')
const {notebook}=require('../electron/notebook.cjs')
const {turnSignals}=require('../electron/codex-index.cjs')
const {createSessionAlerts}=require('../electron/session-alerts.cjs')

async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'alerts-'))
  t.after(()=>fs.rm(root,{recursive:true,force:true}))
  const now=Date.now(),since=now-5000
  const notes=notebook(root)
  async function hook(provider,live,{at=now-100,id=randomUUID(),turnId=randomUUID()}={}){
    const dir=path.join(root,provider+'-events')
    await fs.mkdir(dir,{recursive:true})
    await fs.writeFile(path.join(dir,id+'.json'),JSON.stringify({live,at,turnId,private:'secret'}))
    return {provider,id,turnId}
  }
  return {root,now,since,notes,hook}
}

test('read-only polling ignores startup history, malformed, future, oversized and non-actionable signals',async t=>{
  const {root,now,since,hook}=await fixture(t)
  const poll=createSessionAlerts(root,{clock:()=>now,signals:()=>[]})
  for(const invalid of [undefined,null,0,-1,now+1,'0'])assert.deepEqual(await poll(invalid),[])
  assert.deepEqual(await poll(since),[])
  assert.deepEqual(await fs.readdir(root),[])
  await hook('codex','done',{at:since})
  await hook('claude','waiting',{at:since-1})
  await hook('codex','failed',{at:now+5})
  await hook('codex','waiting',{id:'bad'})
  await hook('codex','working')
  await hook('claude','stopped')
  const folder=path.join(root,'codex-events')
  for(const body of ['{',JSON.stringify({at:now,live:'waiting',private:'x'.repeat(4096)})]){
    await fs.writeFile(path.join(folder,randomUUID()+'.json'),body)
  }
  const waiting=await hook('claude','waiting')
  await hook('antigravity','failed')
  await hook('codex','done')
  const calls=await Promise.all([poll(since),poll(since)])
  assert.deepEqual(calls.flat().map(x=>[x.title,x.message]),[['Claude Code','等待确认'],['Antigravity','执行失败'],['Codex','本轮结束']])
  assert.equal(calls[0][0].data.id,waiting.id)
  assert.doesNotMatch(JSON.stringify(calls),/secret|turnId/)
  assert.deepEqual(await poll(since),[])
  await hook('claude','waiting',{...waiting,at:now})
  assert.deepEqual(await poll(since),[])
  await hook('claude','done',{...waiting,at:now})
  assert.equal((await poll(since))[0].message,'本轮结束')
  assert.deepEqual((await fs.readdir(root)).sort(),['antigravity-events','claude-events','codex-events'])
})

test('a late Codex SQLite failure replaces Stop for that turn, never revives it on a later poll',async t=>{
  const {root,now,since,hook}=await fixture(t)
  let time=now
  const {id,turnId}=await hook('codex','done')
  const db=new DatabaseSync(path.join(root,'thread_history_1.sqlite'))
  db.exec('CREATE TABLE thread_turns(thread_id,turn_id,rollout_ordinal,status,completed_at)')
  db.prepare('INSERT INTO thread_turns VALUES (?,?,1,?,?)').run(id,turnId,'failed',Math.floor((now-100)/1000))
  db.close()
  const state=new DatabaseSync(path.join(root,'state_5.sqlite'))
  state.exec('CREATE TABLE threads(id,archived,attached_thread_parent_id,source)')
  state.prepare("INSERT INTO threads VALUES (?,0,NULL,'cli')").run(id)
  state.close()
  const poll=createSessionAlerts(root,{clock:()=>time,signals:start=>turnSignals(start,root)})
  assert.deepEqual((await poll(since)).map(x=>x.message),['执行失败'])
  time+=5000
  assert.deepEqual(await poll(now),[])
  await hook('codex','done',{id,turnId,at:now})
  assert.deepEqual(await poll(now),[])
  await hook('codex','waiting',{id,at:now})
  assert.deepEqual((await poll(now)).map(x=>x.message),['等待确认'])
})

test('completion only includes counts and focus targets, plain revisions are announced once without modifying notes',async t=>{
  const {root,now,since,notes,hook}=await fixture(t)
  const poll=createSessionAlerts(root,{clock:()=>now,signals:()=>[]})
  const row=await hook('claude','done',{at:now-500})
  let saved=await notes('get',row)
  const save=async body=>{saved=await notes('save',row,{body,revision:saved.revision})}
  await save('private text')
  const file=path.join(root,'notes',saved.noteId,'session.json')
  const before=await fs.readFile(file,'utf8')
  const [first]=await poll(since)
  assert.equal(first.message,'本轮结束 · 查看笔记')
  assert.equal(first.data.focusNote,true)
  assert.doesNotMatch(JSON.stringify(first),/private|revision|noteId/)
  assert.equal(await fs.readFile(file,'utf8'),before)
  const done=async at=>{
    await hook(row.provider,'done',{id:row.id,at})
    return (await poll(since))[0]
  }
  assert.equal((await done(now-400)).message,'本轮结束')
  await save('new text')
  assert.equal((await done(now-300)).message,'本轮结束 · 查看笔记')
  await save('- [ ] task 1\n- [x] task 2')
  assert.equal((await done(now-200)).data.count,1)
  await save('- [x] task')
  assert.equal((await done(now-100)).data.focusNote,undefined)
  await save('reviewed')
  await notes('review',row,{revision:saved.revision})
  assert.equal((await done(now)).data.focusNote,undefined)
})

test('overlap collects delayed verdicts once, skips disabled intervals and matches a Hook without a turn ID',async t=>{
  const {root,now,since,hook}=await fixture(t)
  let time=now,rows=[]
  const poll=createSessionAlerts(root,{clock:()=>time,signals:()=>rows})
  const id=randomUUID(),turnId=randomUUID(),at=Math.floor((now-500)/1000)*1000
  await hook('codex','done',{id,turnId:null,at:at+1})
  assert.equal((await poll(since)).length,1)
  time+=5000
  rows=[{id,turnId,at,live:'done'}]
  assert.deepEqual(await poll(now),[])
  const second={id:randomUUID(),turnId:randomUUID(),at:now+3000,live:'failed'}
  rows.push(second)
  time+=5000
  assert.deepEqual((await poll(now+5000)).map(n=>n.data.id),[second.id])
  time+=30000
  rows.push({...second,id:randomUUID(),at:now+36000})
  assert.deepEqual(await poll(now+38000),[])
})

test('Codex second precision, interrupted turns and delayed duplicate stops do not create false completions',async t=>{
  const {root,now,since,hook}=await fixture(t)
  const at=Math.floor(now/1000)*1000-1000
  const id=randomUUID(),turnId=randomUUID()
  let rows=[]
  const poll=createSessionAlerts(root,{clock:()=>now,signals:()=>rows})
  await hook('codex','done',{id,turnId:null,at:at-50})
  assert.equal((await poll(since)).length,1)
  rows=[{id,at,turnId,live:'done'}]
  assert.deepEqual(await poll(since),[])
  const stopped=await hook('codex','done',{at:at+10})
  rows.push({...stopped,at,live:'stopped'})
  assert.deepEqual(await poll(since),[])
  assert.deepEqual(await poll(since),[])
  const next=await hook('codex','done',{id,at:at+20})
  rows=[{...next,at,live:'done'}]
  assert.deepEqual((await poll(since)).map(a=>a.data.id),[id])
  assert.deepEqual(await poll(since),[])
})

test('same-second indexed verdict cannot alternate with the previous turn on overlapping polls',async t=>{
  const {root,now,since,hook}=await fixture(t)
  const at=Math.floor(now/1000)*1000-1000
  const previous=await hook('codex','done',{at})
  const current={...previous,at,turnId:randomUUID(),live:'failed'}
  const poll=createSessionAlerts(root,{clock:()=>now,signals:()=>[current]})
  assert.deepEqual((await poll(since)).map(a=>a.message),['执行失败'])
  assert.deepEqual(await poll(since),[])
})

test('more than twelve simultaneous reminders drain once while they are still fresh',async t=>{
  const {root,now,since,hook}=await fixture(t)
  const poll=createSessionAlerts(root,{clock:()=>now,signals:()=>[]})
  for(let i=0;i<14;i++)await hook('claude','waiting',{at:now-i})
  const first=await poll(since),second=await poll(now)
  assert.equal(first.length,12)
  assert.equal(second.length,2)
  assert.equal(new Set([...first,...second].map(a=>a.data.id)).size,14)
  assert.deepEqual(await poll(now),[])
})

test('an older Hook without turn IDs can still report a new request after completion',async t=>{
  const {root,now,since,hook}=await fixture(t)
  const poll=createSessionAlerts(root,{clock:()=>now,signals:()=>[]})
  const session={id:randomUUID(),turnId:null}
  await hook('codex','done',{...session,at:now-3000})
  assert.equal((await poll(since)).length,1)
  await hook('codex','waiting',{...session,at:now-2000})
  assert.deepEqual((await poll(since)).map(a=>a.message),['等待确认'])
  assert.deepEqual(await poll(since),[])
})

test('a legacy snapshot without turn metadata is never replayed by an overlapping poll',async t=>{
  const {root,now,since,hook}=await fixture(t)
  const poll=createSessionAlerts(root,{clock:()=>now,signals:()=>[]})
  for(const agent of ['claude','antigravity'])await hook(agent,'done',{turnId:null})
  assert.equal((await poll(since)).length,2)
  assert.deepEqual(await poll(now),[])
})
