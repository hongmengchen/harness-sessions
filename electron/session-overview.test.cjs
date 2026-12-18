const test=require('node:test'),assert=require('node:assert/strict')
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os')
const {randomUUID}=require('node:crypto')
const {summarizeProviders}=require('./session-overview.cjs')
const {recentEvents,record}=require('./claude-hook.cjs')
const {createHarnessHistory}=require('./harness-history.cjs')

test('counts each unarchived session once and keeps unknown and unavailable states distinct',()=>{
  const now=1800000000000,old=now-16*60000
  const providers=[
    {id:'codex',name:'Codex',status:'ready',cursor:{active:false,archived:null},sessions:[
      {id:'a',title:'Task A',updatedAt:4},{id:'b',title:'Task B',updatedAt:3},{id:'a',title:'Task A',updatedAt:4},
      {id:'c',hook:{live:'working',at:old}},{id:'archive',archived:true}
    ]},
    {id:'claude',name:'Claude Code',status:'ready',cursor:null,sessions:[{id:'a'},{id:'b'},{id:'c'},{id:'d'}]},
    {id:'antigravity',name:'Antigravity',status:'ready',cursor:null,sessions:[{id:'a'}]},
    {id:'missing',name:'Missing',status:'error',sessions:[]}
  ]
  const result=summarizeProviders(providers,{
    codexEvents:new Map([['a',{live:'working',at:now-100}],['b',{live:'waiting',at:now-100}]]),
    claudeEvents:new Map([['a',{live:'working',at:now-100}],['b',{live:'done',at:now-100}],['c',{live:'waiting',at:now+1}]]),
    claudeAgents:[{id:'a',live:'waiting'},{id:'d',live:'working'},{id:'d',live:'waiting'}]
  },now)
  assert.deepEqual(result[0].counts,{total:3,working:1,waiting:1,other:0,unknown:1})
  assert.deepEqual(result[0].active.map(s=>s.id),['b','a'])
  assert.equal(result[0].complete,true)
  assert.deepEqual(result[1].counts,{total:4,working:0,waiting:1,other:1,unknown:2})
  assert.deepEqual(result[2].counts,{total:1,working:0,waiting:0,other:0,unknown:1})
  assert.equal(result[2].liveSupported,false)
  assert.equal(result[3].counts,null)
  assert.equal(summarizeProviders([{id:'codex',status:'ready',sessions:[],cursor:{active:'next'}}])[0].complete,false)
})

test('Claude status reader returns only recent valid metadata from its own event files',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'session-overview-events-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:4}))
  const id=randomUUID(),stale=randomUUID(),bad=randomUUID()
  await record({session_id:id,hook_event_name:'UserPromptSubmit',prompt:'secret'},dir)
  await fs.writeFile(path.join(dir,stale+'.json'),JSON.stringify({live:'working',at:Date.now()-16*60000}))
  await fs.writeFile(path.join(dir,bad+'.json'),JSON.stringify({live:'working',at:Date.now(),payload:'x'.repeat(5000)}))
  await fs.writeFile(path.join(dir,'not-a-session.json'),JSON.stringify({live:'working',at:Date.now()}))
  const events=await recentEvents(dir)
  assert.deepEqual([...events.keys()],[id])
  assert.deepEqual(Object.keys(events.get(id)).sort(),['at','live'])
})

test('overview combines the provider catalog, recent signals and a single Claude process query',async()=>{
  const now=Date.now(),calls=[]
  const history=createHarnessHistory({
    detect:async id=>({file:id+'.exe',version:'1.0.0'}),desktopProjects:async()=>({}),claudeRelations:async()=>new Map(),
    listCodex:async()=>({projects:[],threads:[{id:'codex-1',name:'Codex task',updatedAt:now/1000}],cursor:null}),
    loadClaude:async()=>({listSessions:async()=>[{sessionId:'claude-1',summary:'Claude task',lastModified:now}]}),
    antigravity:{list:async()=>({available:true,projects:[],sessions:[{id:'agy-1',title:'AG',updatedAt:now}]})},
    codexSignals:async()=>new Map([['codex-1',{live:'working',at:now}]]),
    claudeSignals:async()=>new Map(),claudeAgents:async file=>{calls.push(file);return [{sessionId:'claude-1',status:'waiting',pid:1}]}
  })
  const result=await history.overview()
  assert.equal(result.providers.find(p=>p.id==='codex').counts.working,1)
  assert.equal(result.providers.find(p=>p.id==='claude').counts.waiting,1)
  assert.equal(result.providers.find(p=>p.id==='antigravity').liveSupported,false)
  assert.deepEqual(calls,['claude.exe'])
})
