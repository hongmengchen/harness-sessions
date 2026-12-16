const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const { randomUUID } = require('node:crypto')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { DatabaseSync } = require('node:sqlite')
const { createHarnessHistory } = require('./harness-history.cjs')
const { createProjectIndex, readDesktopProjects } = require('./harness-projects.cjs')
const { createAntigravity } = require('./antigravity.cjs')
const { readJsonTail } = require('./harness-pagination.cjs')

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'session-native-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('Codex resolves desktop aliases, manual ordering, custom sections and pins separately', async t => {
  const dir = temporary(t)
  fs.writeFileSync(path.join(dir, '.codex-global-state.json'), JSON.stringify({
    'local-projects': { legacy: { name: 'Old project', rootPaths: [dir] } },
    'app-server-project-id-by-legacy-project-id-by-host': { ['local:' + dir]: { legacy: 'b' } },
    'thread-project-assignments': { t1: { projectId: 'legacy' } },
    'sidebar-project-thread-orders': { legacy: { threadIds: ['t2', 't1'] } },
    'electron-persisted-atom-state': {},
    'electron-renderer-content-owner': 'current',
    'electron-owner-atoms:other': { 'app-server-pinned-thread-order-v1': ['t2'] },
    'electron-owner-atoms:current': {
      'unified-sidebar-project-order-v1': ['codex:project:legacy'],
      'flat-project-sidebar-preferences-v1': { chatSortMode: 'manual', projectSortMode: 'manual' },
      'app-server-pinned-thread-order-v1': ['t0']
    }
  }))
  const desktop = await readDesktopProjects(dir)
  const native = [{id:'a',name:'A',roots:[]},{id:'b',name:'B',roots:[]}]
  const index = createProjectIndex(native, desktop, [{id:'s',name:'Custom'}])
  const rows = [{id:'t0'}, {id:'t1'}, {id:'t2',nativeProject:'b'}, {id:'t3',sectionId:'s'}].map(index.decorate)
  assert.equal(rows[0].pin, 0)
  assert.equal(rows[1].projectId, 'codex:b')
  assert.equal(rows[1].position, 1)
  assert.equal(rows[2].position, 0)
  assert.equal(rows[3].groupId, 'codex:section:s')
  assert.deepEqual(index.ordered(rows).map(p => p.name), ['Custom','B','A'])
  const recent = createProjectIndex(native, { ...desktop, preferences: { projectSortMode:'updated_at',chatSortMode:'created_at' } })
  const session = recent.decorate({ id:'t1', createdAt:3, updatedAt:4 })
  assert.equal(session.position, undefined)
  assert.equal(session.sortStamp, 3)
  assert.deepEqual(recent.ordered([session,{projectId:'codex:a',updatedAt:9}]).map(p => p.name), ['A','B'])
})

test('Antigravity uses every native root, explicit project ID, pinned projects and independent supplements', async t => {
  const dir = temporary(t)
  const folder = path.join(dir,'config','projects')
  const app = path.join(dir, 'antigravity')
  const storage = path.join(dir, 'storage.json')
  fs.mkdirSync(folder, {recursive:true})
  fs.mkdirSync(app)
  const one = pathToFileURL(path.join(dir, 'one')).href
  const two = pathToFileURL(path.join(dir, 'two')).href
  for (const [id, resources] of [['a',[{folderUri:one},{gitFolder:{folderUri:two}}]],['b',[{folderUri:one}]],['c',[]]]) {
    fs.writeFileSync(path.join(folder,id+'.json'),JSON.stringify({id,name:id,projectResources:{resources}}))
  }
  fs.writeFileSync(storage,JSON.stringify({pinnedProjectIds:'["c"]',projectsOrder:'["b","a"]',projectsFolderSortBy:'manual'}))
  const db = new DatabaseSync(path.join(app, 'conversation_summaries.db'))
  db.exec('CREATE TABLE conversation_summaries(conversation_id,title,preview,workspace_uris,last_modified_time,nesting_depth,step_count,project_id)')
  const add = db.prepare("INSERT INTO conversation_summaries VALUES (?, 'example', '', ?, '2026-12-16 12:00:00+00:00', 0, 3, ?)")
  add.run(randomUUID(),JSON.stringify([one,two]),'a')
  add.run(randomUUID(),JSON.stringify([two]),null)
  db.close()
  const cli = path.join(dir, 'antigravity-cli','brain',randomUUID(),'.system_generated','logs')
  fs.mkdirSync(cli,{recursive:true})
  fs.writeFileSync(path.join(cli,'transcript.jsonl'),JSON.stringify({type:'USER_INPUT',content:'hello'}))
  const data = await createAntigravity(dir,storage).list()
  assert.deepEqual(data.projects.map(p=>p.name),['c','b','a','其他本地记录'])
  assert.deepEqual(data.projects[2].roots,[path.join(dir,'one'),path.join(dir,'two')])
  assert.equal(data.sessions.filter(s=>s.projectId==='antigravity:a').length,2)
  assert.equal(data.sessions.find(s=>s.canResume).supplemental,true)
})

test('Claude opens only the latest page, with UTF-8 across chunks, partial final line and concurrent appends', async t => {
  const home = temporary(t)
  const project = path.join(home,'projects','encoded-name')
  fs.mkdirSync(project,{recursive:true})
  const file = path.join(project,'session.jsonl')
  const row = (i,extra={}) => JSON.stringify({type:'user',message:{content:'问题'+i},...extra})
  const lines = Array.from({length:55},(_,i)=>row(i))
  lines.splice(44,0,row('ignore',{isSidechain:true}),row('ignore',{isMeta:true}))
  lines.push(row('尾'.repeat(60000)), '{')
  fs.writeFileSync(file,lines.join('\r\n'))
  const h = createHarnessHistory({
    claudeHome:home, codexIndex:null, detect:async()=>({error:'offline'}),
    desktopProjects:async()=>({}), antigravity:createAntigravity(home),
    loadClaude:async()=>({listSessions:async()=>[{sessionId:'session',cwd:project,lastModified:42}],
      getSessionMessages:async()=>assert.fail('forward SDK should not be called')})
  })
  await h.list()
  const last = await h.read('claude','session',null,true,true)
  assert.equal(last.messages.length,20)
  assert.equal(last.messages[0].blocks[0].text,'问题36')
  assert.equal(last.messages.at(-1).blocks[0].text,'问题'+'尾'.repeat(60000))
  fs.appendFileSync(file,'\n'+row('later'))
  const earlier = await h.read('claude','session',last.cursor,true,true)
  assert.equal(earlier.messages.at(-1).blocks[0].text,'问题35')
  assert.equal(earlier.messages[0].blocks[0].text,'问题16')
  assert.equal((await h.read('claude','session',null,false,true)).messages.length,40)
  fs.truncateSync(file,0)
  await assert.rejects(h.read('claude','session',last.cursor,true,true),/文件已变化/)
})

test('byte budget stops before scanning the rest of a long filtered transcript', async t => {
  const file = path.join(temporary(t),'tail.jsonl')
  fs.writeFileSync(file,'{"old":true}\n'+JSON.stringify({skip:'x'.repeat(4194304)})+'\n{"new":true}')
  const convert = r => r.skip ? null : r
  const last = await readJsonTail(file,null,convert)
  assert.deepEqual(last.messages,[{new:true}])
  assert.deepEqual(await readJsonTail(file,last.cursor,convert),{messages:[{old:true}],cursor:null})
})
