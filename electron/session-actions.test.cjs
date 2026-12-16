const test = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { createHarnessHistory } = require('./harness-history.cjs')

const id = randomUUID()
const at = 2000
async function setup({ archived = false, agents = [], signal = async () => undefined, changeCodex = assert.fail } = {}) {
  const log = []
  const entry = { sessionId: id, cwd: process.cwd(), summary: 'fixture', lastModified: at, fileSize: 42, archived }
  const sdk = {
    listSessions: async () => [entry],
    getSessionInfo: async () => entry
  }
  for (const action of ['archiveSession', 'unarchiveSession', 'deleteSession']) {
    sdk[action] = async (target, options) => log.push([action, target, options])
  }
  const thread = { id, name: 'sample', updatedAt: 2, cwd: entry.cwd }
  const h = createHarnessHistory({
    detect: async () => ({file: 'test', version: '1'}),
    desktopProjects: async () => ({}),
    listCodex: async () => ({projects: [], threads: archived ? [] : [thread]}),
    archivedCodex: async () => archived ? [thread] : [],
    signal, changeCodex, claudeAgents: async () => agents, loadClaude: async () => sdk,
    antigravity: {list: async () => ({available:true,sessions:[{id,updatedAt:at}]})}
  })
  const {providers} = await h.list()
  const archive = await h.archived(providers)
  assert.deepEqual(archive.map(p => [p.id,p.sessions.length]), [['codex',+archived],['claude',+archived]])
  return {h, entry, sdk, log}
}

function approve(method, options) {
  assert.equal(method,'confirm')
  assert.equal(options.cancelId,0)
  assert.equal(options.defaultId,0)
  assert.ok(options.detail.includes(id))
  assert.ok(options.detail.includes(process.cwd()))
  return {response:1}
}

test('rejects unlisted IDs, stale timestamps, direct permanent deletion and unsupported sources before confirmation',async()=>{
  const {h,log}=await setup()
  for(const args of [['codex',randomUUID(),'archive',at],['claude',id,'archive',at-1],['claude',id,'delete',at],
    ['codex',id,'delete',at],['claude',id,'constructor',at],['antigravity',id,'archive',at]]) {
    await assert.rejects(h.change(assert.fail,...args),/找不到|不可用/)
  }
  assert.equal(log.length,0)
})

test('archive and restore only the correct Claude project with explicit native approval',async()=>{
  for(const archived of [false,true]){
    const {h,log}=await setup({archived})
    const action=archived?'unarchive':'archive'
    assert.equal(await h.change(()=>({response:0}),'claude',id,action,at),false)
    assert.equal(await h.change(approve,'claude',id,action,at),true)
    assert.deepEqual(log,[[action+'Session',id,{dir:process.cwd()}]])
    await assert.rejects(h.change(approve,'claude',id,action,at),/找不到/)
  }
})

test('delete requires two confirmations, cancellation and edits abort before the SDK call',async()=>{
  for(const outcome of ['cancel','changed','ok']){
    const {h,log,entry}=await setup({archived:true})
    let dialogs=0
    const run=h.change((method,opts)=>{
      assert.match(opts.detail,/无法撤销/)
      if(++dialogs===2){
        if(outcome==='cancel')return {response:0}
        if(outcome==='changed')entry.fileSize++
      }
      return approve(method,opts)
    },'claude',id,'delete',at)
    if(outcome==='changed')await assert.rejects(run,/变化/)
    else assert.equal(await run,outcome==='ok')
    assert.equal(dialogs,2)
    assert.deepEqual(log,outcome==='ok'?[['deleteSession',id,{dir:process.cwd()}]]:[])
  }
})

test('active or changed sessions cannot be deleted and SDK errors never trigger a retry',async()=>{
  const active=await setup({archived:true,agents:[{sessionId:id,status:'busy'}]})
  await assert.rejects(active.h.change(assert.fail,'claude',id,'delete',at),/进程/)
  const {h,entry,sdk}=await setup({archived:true})
  entry.archived=false
  await assert.rejects(h.change(assert.fail,'claude',id,'delete',at),/归档状态/)
  entry.archived=true
  let attempts=0
  sdk.deleteSession=async()=>{attempts++;throw Error('private detail')}
  await assert.rejects(h.change(approve,'claude',id,'delete',at),/核对状态/)
  assert.equal(attempts,1)
})

test('Codex passes the checked snapshot to the App Server adapter after both dialogs', async()=>{
  const events=[]
  const {h}=await setup({archived:true,changeCodex:async(file,target,action,revision,archived)=>{
    assert.equal(target,id)
    assert.equal(archived,true)
    events.push(action)
    if(action==='check')return 'snapshot'
    assert.equal(revision,'snapshot')
  }})
  await h.change((...args)=>{events.push('confirm');return approve(...args)},'codex',id,'delete',at)
  assert.deepEqual(events,['check','confirm','confirm','delete'])
})

test('Codex waiting signal blocks the action even if it arrives during confirmation',async()=>{
  let live='waiting'
  const {h}=await setup({archived:true,signal:async()=>({live,at:Date.now()}),changeCodex:async(_,__,action)=>{
    assert.equal(action,'check')
    return 'revision'
  }})
  await assert.rejects(h.change(assert.fail,'codex',id,'delete',at),/仍在运行/)
  live='done'
  await assert.rejects(h.change((...args)=>{
    live='waiting'
    return approve(...args)
  },'codex',id,'delete',at),/已恢复活动/)
})

test('linked review includes archives, distinguishes identical agent IDs and never mutates on preflight',async()=>{
  for(const archived of [true,false]){
    const {h,log}=await setup({archived,changeCodex:async(file,target,action)=>{assert.equal(action,'check');return 'snapshot'}})
    const {rows,errors}=await h.associations()
    assert.deepEqual(errors,[])
    assert.equal(new Set(rows.map(r=>r.key)).size,3)
    assert.equal(rows.filter(r=>r.archived).length,archived?2:0)
    for(const provider of ['claude','codex'])await h.change(assert.fail,provider,id,'check',at)
    assert.equal(log.length,0)
  }
})
