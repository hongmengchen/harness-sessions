const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {randomUUID} = require('node:crypto')
const {sideTree} = require('../src/session-tree.ts')
const manifest = require('./plugin.json')
const {manageHooks} = require('../electron/codex-hook-settings.cjs')

async function fixture(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'session-v2-'))
  t.after(()=>fs.rm(root,{recursive:true,force:true}))
  const dir=path.join(root,manifest.id), legacy=path.join(root,'v1.json')
  await fs.writeFile(legacy,'{"finalOnly":false}')
  const methods=new Map(), events=[], calls=[]
  const native=async(action,value)=>{calls.push({action,value});return {response:0}}
  const row={provider:'codex',id:randomUUID(),title:'演示',updatedAt:123,workspace:root}
  const createHistory=({eventsDir})=>{
    assert.equal(eventsDir,dir)
    return {
      list:async()=>({providers:[{id:'codex',status:'ready',sessions:[row,{...row,archived:true}]}]}),
      change:async()=>true
    }
  }
  await require('../electron/backend.cjs').start({generation:2,dir,legacy,createHistory,
    handle:(name,handler)=>{assert(!methods.has(name));methods.set(name,handler)},
    emit:(name,value)=>events.push({name,value})})
  return {root,dir,legacy,methods,events,calls,row,call:(name,...args)=>methods.get(name)(native,...args)}
}

test('legacy compatibility registers its exact subset of v2 and isolates preferences and tray previews',async t=>{
  const {dir,legacy,methods,events,call,row}=await fixture(t)
  assert.equal(manifest.protocol,2)
  // The Electron fixture exercises v1 handlers. Rust-only operations are
  // exercised directly against the packaged worker by Core's verify suite.
  const native = ['hidden-sessions','note-history','note-connect','auto-hide','log-level','diagnostics']
  const desktop = require('../plugin.json').methods
  assert.deepEqual([...methods.keys()].sort(),[...desktop].sort())
  assert.deepEqual([...desktop, 'session.alerts', ...native].sort(),[...manifest.methods].sort())
  assert.equal(await call('mode',false,true),true)
  assert.equal(await call('mode',false),false)
  assert.equal(await call('list-view','recent'),'recent')
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir,'settings.json'))),{finalOnly:false,listView:'recent'})
  assert.equal(await fs.readFile(legacy,'utf8'),'{"finalOnly":false}')
  assert.deepEqual((await call('harness-list','active')).providers[0].sessions,[row])
  assert.deepEqual(events.at(-1),{name:'session-tray',value:[{agent:'codex',id:row.id,title:row.title,updatedAt:123}]})
  await call('harness-change','codex',row.id,'archive',123)
  assert.deepEqual(events.slice(-2).map(e=>e.name),['session-tray','session-changed'])
  assert.deepEqual(events.at(-2).value,[])
})

test('notes share revisions, reminders, attachment checks and native actions',async t=>{
  const {events,call,calls,row}=await fixture(t)
  const blank=await call('notebook','get',row)
  const saved=await call('notebook','save',row,{revision:blank.revision,body:'- [ ] 复核'})
  assert.ok(events.some(e=>e.name==='notes-changed'))
  assert.deepEqual(await call('session.reminder','codex',row.id),{count:1})
  await assert.rejects(call('notebook','save',row,{revision:blank.revision,body:'覆盖'}))
  assert.equal((await call('notebook','get',row)).revision,saved.revision)
  const base64='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const src=await call('notebook','image',row,{ext:'png',base64})
  await assert.rejects(call('note-copy-image',{...row,id:randomUUID()},src,base64))
  await assert.rejects(call('harness-open-link','file:///private'))
  assert.equal(calls.length,0)
  await call('note-copy-image',row,src,base64)
  await call('note-copy','复核')
  await call('harness-open-link','https://example.invalid')
  assert.deepEqual(calls.map(x=>x.action),['copy-image','copy','external'])
})

test('ensure is read-only, all three providers refuse to take over another profile’s hook',async t=>{
  const {dir,root,call,calls}=await fixture(t)
  const original=process.env.CODEX_HOME
  process.env.CODEX_HOME=root
  t.after(()=>{if(original===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=original})
  assert.equal((await call('codex-hooks','ensure')).present,false)
  assert.equal(calls.length,0)
  assert.deepEqual(await fs.readdir(dir),[])
  const detect=async()=>({file:process.execPath}), yes=async()=>({response:1})
  assert.equal((await manageHooks(yes,dir,'ensure',root,detect,'codex',2)).present,false)
  await assert.rejects(fs.stat(path.join(root,'hooks.json')),{code:'ENOENT'})
  for(const agent of ['codex','claude','agy']){
    const home=path.join(root,agent), old=path.join(root,'old')
    const manage=(d,action,generation)=>agent==='agy'
      ? require('../electron/antigravity-hook.cjs').manage(yes,d,action,home,detect,generation)
      : manageHooks(yes,d,action,home,detect,agent,generation)
    const file=path.join(home,agent==='claude'?'settings.json':'hooks.json')
    await manage(old,'install',1)
    const before=await fs.readFile(file,'utf8')
    assert.equal((await manage(dir,'status',2)).foreign,true)
    for(const action of ['install','remove'])await assert.rejects(manage(dir,action,2),/另一个版本/)
    assert.equal(await fs.readFile(file,'utf8'),before)
    await manage(old,'remove',1)
    await manage(dir,'install',2)
    assert.equal((await manage(old,'status',1)).foreign,true)
    assert.equal((await manage(dir,'status',2)).present,true)
    if(agent==='codex'){
      const script=(await fs.readdir(path.join(dir,'hooks'))).find(f=>f.startsWith('codex-v2-hook-'))
      const id=randomUUID()
      await require(path.join(dir,'hooks',script)).record({session_id:id,hook_event_name:'UserPromptSubmit'})
      assert.equal((await require('../electron/codex-hook.cjs').recentEvent(id,path.join(dir,'codex-events'))).live,'working')
    }
    await manage(dir,'remove',2)
  }
})

test('one index covers deep chains, cycles, missing parents and provider boundaries',()=>{
  let reads=0
  const row=(id,parentId,provider='codex')=>({provider,id,key:provider+':'+id,get parentId(){reads++;return parentId}})
  const rows=Array.from({length:12000},(_,i)=>row(String(i),i?String(i-1):undefined)).reverse()
  rows.push(row('x','y'),row('y','x'),row('child','x'),row('other','0','claude'))
  const tree=sideTree(rows),built=reads
  assert.ok(built<rows.length*6)
  for(const r of rows)assert.equal(tree.rootKeys.get(r.key),/^\d+$/.test(r.id)?'codex:0':r.key)
  assert.equal(reads,built)
  assert.equal(tree.roots.length,5)
})

test('Antigravity does not remove a shared block containing hooks from both generations',async t=>{
  const {root,dir}=await fixture(t)
  const {manage}=require('../electron/antigravity-hook.cjs')
  const file=path.join(root,'hooks.json')
  const apply=(d,generation,action)=>manage(async()=>({response:1}),d,action,root,async()=>({file:process.execPath}),generation)
  const old=path.join(root,'old')
  await apply(old,1,'install')
  const legacy=JSON.parse(await fs.readFile(file,'utf8'))
  await apply(old,1,'remove')
  await apply(dir,2,'install')
  const config=JSON.parse(await fs.readFile(file,'utf8'))
  const name='hmck-harness-sessions'
  config[name].Stop.push(legacy[name].Stop[0])
  for(const [folder,generation] of [[dir,2],[old,1]]){
    const mixed=JSON.stringify(config)
    await fs.writeFile(file,mixed)
    assert.equal((await apply(folder,generation,'status')).foreign,true)
    await assert.rejects(apply(folder,generation,'remove'),/另一个版本|混合/)
    assert.equal(await fs.readFile(file,'utf8'),mixed)
    config[name].Stop.reverse()
  }
})
