const assert = require('node:assert/strict')
const test = require('node:test')
const path = require('node:path')
const fs = require('node:fs')
const { tmpdir } = require('node:os')
const { pathToFileURL } = require('node:url')
const { randomUUID } = require('node:crypto')
const { DatabaseSync } = require('node:sqlite')
const { readIndex } = require('./codex-index.cjs')
const { createAntigravity, readPage } = require('./antigravity.cjs')
const { createHarnessHistory: createHistory } = require('./harness-history.cjs')
const createHarnessHistory = options => createHistory({
  codexIndex: null, loadClaude: async () => ({ listSessions: async () => [] }), ...options
})
const { record, recentEvents } = require('./codex-hook.cjs')

function temp(t) {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'session-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
const unavailable = async () => ({ error: 'missing' })
const detect = async id => id === 'codex' ? { version: 'test' } : unavailable()

test('Codex project list includes older threads and correct worktrees without scanning transcripts', async t => {
  const dir = temp(t)
  const cwd = path.join(dir,'worktrees','abc','repo')
  const main = path.join(dir,'main')
  fs.mkdirSync(cwd, { recursive:true })
  fs.writeFileSync(path.join(cwd,'.git'),'gitdir: ' + path.join(main,'.git','worktrees','slot') + '\n')
  const db = new DatabaseSync(path.join(dir,'state_5.sqlite'))
  db.exec(`CREATE TABLE projects(id,name,position);
    CREATE TABLE project_roots(project_id,path,position);
    CREATE TABLE threads(id,cwd,git_branch,project_id,name,title,recency_at_ms,updated_at,archived,source,attached_thread_parent_id);
    INSERT INTO projects VALUES ('one','Repository',0)`)
  db.prepare('INSERT INTO project_roots VALUES (?,?,0)').run('one',main)
  const insert = db.prepare("INSERT INTO threads VALUES (?,?,NULL,NULL,?,'preview',?,99,?,'vscode',?)")
  for (let i=0;i<33;i++) insert.run('t'+i,cwd,'Title '+i,i,Number(i===31),i>=31?'t30':null)
  db.close()
  const scans = []
  const codexIndex = async scope => {
    const result = await readIndex(dir, dir, scope)
    scans.push([scope, result.threads.length, result.archivedAttached.length])
    return result
  }
  const h = createHarnessHistory({ detect:async id=>id==='codex'?{version:'test',file:'fixture'}:unavailable(), codexIndex, desktopProjects:async()=>({}),
    archivedCodex:async()=>[], antigravity:createAntigravity(dir), listCodex:async()=>assert.fail('unexpected server') })
  const page = (await h.list()).providers[0]
  assert.equal(page.sessions.length,32)
  assert.equal(page.sessions.find(s=>s.id==='t32').parentId,'t30')
  assert.equal(page.sessions[0].title,'Title 32')
  assert.equal(page.sessions.at(-1).projectId,'codex:one')
  assert.equal(page.sessions[0].workspace,cwd)
  assert.equal((await h.recent()).sessions.length,32)
  const archived=await h.archived([page])
  assert.equal(archived[0].sessions[0].id,'t31')
  assert.equal(archived[0].sessions[0].parentId,'t30')
  assert.equal(archived[0].sessions[0].projectId,'codex:one')
  assert.deepEqual(scans, [['active',32,0],['active',32,0],['archived',0,1]])
  fs.unlinkSync(path.join(cwd,'.git'))
  assert.equal((await h.recent()).sessions[0].projectId,null)
})

test('missing Codex schema uses App Server without creating a DB', async t => {
  const dir = temp(t)
  const h = createHarnessHistory({ detect, codexIndex: () => readIndex(dir), desktopProjects:async()=>({}),
    antigravity:createAntigravity(dir), listCodex:async()=>({threads:[{id:'fallback',updatedAt:3}]}) })
  assert.equal((await h.list()).providers[0].sessions[0].id,'fallback')
  assert.deepEqual(fs.readdirSync(dir),[])
})

test('Antigravity reads UTF-8 CRLF pages, tools, broken tail and summary-only entries with no CLI', async t => {
  const dir = temp(t), id = randomUUID(), other = randomUUID(), root = path.join(dir,'antigravity')
  const logs = path.join(root,'brain',id,'.system_generated','logs')
  fs.mkdirSync(logs,{ recursive:true })
  const db = new DatabaseSync(path.join(root,'conversation_summaries.db'))
  db.exec('CREATE TABLE conversation_summaries(conversation_id,title,preview,workspace_uris,last_modified_time,nesting_depth,step_count)')
  for (const key of [id,other,randomUUID(),'../outside']) {
    db.prepare("INSERT INTO conversation_summaries VALUES (?, '名称', '', ?, '2026-10-31 12:45:00+00:00', ?, 80)").run(key,JSON.stringify([pathToFileURL(dir).href]),Number(key!==id && key!==other))
  }
  db.close()
  const rows = [{type:'USER_INPUT',content:'<USER_REQUEST>中文</USER_REQUEST><ADDITIONAL_METADATA>private'},
    {type:'PLANNER_RESPONSE',tool_calls:[{name:'example',args:{}}]},
    ...Array.from({length:41},(_,i)=>({type:'PLANNER_RESPONSE',content:'回答'+i}))]
  fs.writeFileSync(path.join(logs,'transcript_full.jsonl'),rows.map(r=>JSON.stringify(r)).join('\r\n')+'\r\n{')
  const h=createHarnessHistory({detect:unavailable,desktopProjects:async()=>({}),antigravity:createAntigravity(dir)})
  const provider=(await h.list()).providers.find(p=>p.id==='antigravity')
  assert.equal(provider.sessions.length,2)
  assert.equal(provider.sessions[0].workspace,dir)
  assert.equal(provider.sessions.find(x=>x.id===other).summaryOnly,true)
  const tail=await h.read('antigravity',id,null,true,true)
  assert.equal(tail.messages.length,20)
  assert.equal(tail.messages[0].blocks[0].text,'回答21')
  assert.equal(tail.messages.at(-1).blocks[0].text,'回答40')
  assert.equal((await h.read('antigravity',id,tail.cursor,true,true)).messages.at(-1).blocks[0].text,'回答20')
  const page=await h.read('antigravity',id,null,true)
  assert.equal(page.messages[0].blocks[0].text,'中文')
  assert.equal(page.messages.length,40)
  const end=await h.read('antigravity',id,page.cursor,true)
  assert.deepEqual(end.messages.map(m=>m.blocks[0].text),['回答39','回答40'])
  assert.equal(end.cursor,null)
  assert.equal((await h.read('antigravity',id)).messages[1].blocks[0].label,'example')
  await assert.rejects(h.read('antigravity',other),/摘要/)
  await assert.rejects(h.read('antigravity','../outside'),/找不到/)
})

test('Antigravity refresh reuses only unchanged log titles and forgets removed records', async t => {
  const dir=temp(t), id=randomUUID()
  const logs=path.join(dir,'antigravity-cli','brain',id,'.system_generated','logs')
  fs.mkdirSync(logs,{recursive:true})
  const file=path.join(logs,'transcript.jsonl')
  const full=path.join(logs,'transcript_full.jsonl')
  const prompt=content=>JSON.stringify({type:'USER_INPUT',content})
  fs.writeFileSync(file,prompt('first'))
  const api=createAntigravity(dir)
  const opened=t.mock.method(fs,'open')
  const reads=()=>opened.mock.calls.filter(c=>c.arguments[0]===file).length
  assert.equal((await api.list()).sessions[0].title,'first')
  assert.equal(reads(),1)
  assert.equal((await api.list()).sessions[0].title,'first')
  assert.equal(reads(),1)
  fs.writeFileSync(file,prompt('changed'))
  assert.equal((await api.list()).sessions[0].title,'changed')
  assert.equal(reads(),2)
  fs.writeFileSync(full,prompt('preferred'))
  assert.equal((await api.list()).sessions[0].title,'preferred')
  fs.unlinkSync(full)
  fs.unlinkSync(file)
  assert.deepEqual((await api.list()).sessions,[])
  await assert.rejects(api.read(id),/摘要/)
})

test('long forward records preserve exact byte cursors across UTF-8, CRLF and incomplete lines', async t => {
  const file=path.join(temp(t),'large.jsonl')
  const row=content=>JSON.stringify({type:'USER_INPUT',content})
  // Split a UTF-8 codepoint at the 64 KiB stream boundary.
  const prefix='null\r\n{broken\n'
  const text='x'.repeat(65535-prefix.length-row('').indexOf('""')-1)+'中文'+'y'.repeat(200000)
  const first=prefix+row(text)+'\r\n'
  fs.writeFileSync(file,first+row('末尾'))
  const page=await readPage(file,0,true,1)
  assert.equal(page.messages[0].blocks[0].text,text)
  assert.equal(page.cursor,Buffer.byteLength(first))
  const last=await readPage(file,page.cursor,true,1)
  assert.equal(last.messages[0].blocks[0].text,'末尾')
  assert.equal(last.cursor,null)
  fs.writeFileSync(file,Buffer.alloc(16*1024*1024+1,120))
  fs.appendFileSync(file,'\n')
  await assert.rejects(readPage(file),/单条记录过大/)
})

test('optional hook ignores subagents and late stops, never persists conversation text', async t => {
  const dir=temp(t), id=randomUUID()
  const event={session_id:id,turn_id:randomUUID(),hook_event_name:'UserPromptSubmit',prompt:'private',cwd:'private'}
  await record({...event,session_id:'../outside'},dir)
  await record({...event,agent_id:'child'},dir)
  assert.deepEqual(fs.readdirSync(dir),[])
  await record(event,dir)
  await record({...event,hook_event_name:'Stop',turn_id:randomUUID()},dir)
  assert.equal((await recentEvents(dir)).get(id).live,'working')
  await record({...event,hook_event_name:'Stop',last_assistant_message:'private'},dir)
  assert.equal((await recentEvents(dir)).get(id).live,'done')
  const file=path.join(dir,id+'.json')
  assert.ok(!fs.readFileSync(file,'utf8').includes('private'))
  fs.writeFileSync(file,JSON.stringify({live:'working',at:Date.now()-910000}))
  assert.equal((await recentEvents(dir)).size,0)
})

test('side chat reads stop at the inherited-history boundary', async () => {
  const boundary={type:'userMessage',content:[{type:'text',text:'Side conversation boundary.\nEverything before this boundary is inherited history.'}]}
  const user=text=>({type:'userMessage',content:[{type:'text',text}]})
  const agent=text=>({type:'agentMessage',phase:'final_answer',text})
  const history=createHarnessHistory({detect,desktopProjects:async()=>({}),codexIndex:async()=>({projects:[],threads:[
    {id:'parent',cwd:'C:/repo',updatedAt:1},{id:'child',attachedToThreadId:'parent',cwd:'C:/repo',updatedAt:2}
  ],indexed:true}),readTurns:async()=>({turns:[{id:'a',status:'completed',items:[user('parent secret'),agent('old')]},
    {id:'b',status:'completed',items:[boundary,user('side question'),agent('side answer')]}],cursor:'older'}),
  readCodex:async()=>({items:[user('parent secret'),boundary,user('side question'),agent('side answer')],cursor:'older'})})
  await history.list()
  for(const final of [true,false]){
    const page=await history.read('codex','child',null,final,true)
    assert.equal(page.cursor,null)
    assert.deepEqual(page.messages.map(m=>m.blocks[0].text),['side question','side answer'])
  }
})
