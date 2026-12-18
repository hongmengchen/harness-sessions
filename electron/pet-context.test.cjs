const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const os=require('node:os')
const {start}=require('./backend.cjs')

test('pet context searches sessions, reports only note counts and validates selection',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'session-pet-context-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  const handlers={},events=[]
  const sessions=[{id:'one',title:'同名任务',workspace:'C:/a',updatedAt:2},
    {id:'two',title:'同名任务',workspace:'C:/b',updatedAt:1}]
  const history={list:async()=>({providers:[{id:'codex',status:'ready',indexed:true,cursor:{active:false},sessions}]}),
    more:async()=>({sessions:[],cursor:null})}
  await start({dir,handle:(key,fn)=>handlers[key]=fn,emit:(...args)=>events.push(args),createHistory:()=>history})
  const call=(name,...args)=>handlers[name](null,...args)
  const search=await call('session.context','search',{query:'同名',provider:'codex'})
  assert.equal(search.items.length,2)
  assert.equal(search.incomplete,false)
  const blank=await call('notebook','get',{provider:'codex',id:'one'})
  await call('notebook','save',{provider:'codex',id:'one'},{revision:blank.revision,body:'私密正文\n- [ ] 任务'})
  const summary=await call('session.context','summary',{provider:'codex',id:'one'})
  assert.deepEqual(summary,{provider:'codex',id:'one',title:'同名任务',hasNote:true,todoCount:1})
  assert(!JSON.stringify(summary).includes('私密正文'))
  await assert.rejects(call('session.context','summary',{provider:'codex',id:'missing'}),/找不到/)
  await assert.rejects(call('session.context','search',{query:'x'.repeat(257)}),/无效/)
  await call('pet-selection',{provider:'codex',id:'one'})
  assert.deepEqual(events.at(-1),['pet-selection',{provider:'codex',id:'one'}])
  assert.throws(()=>call('pet-selection',{provider:'other',id:'one'}),/无效/)
  await call('pet-selection',null)
  assert.deepEqual(events.at(-1),['pet-selection',null])
})
