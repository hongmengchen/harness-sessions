const {app,BrowserWindow,ipcMain,nativeTheme}=require('electron')
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {createHash}=require('node:crypto')
const {setTimeout:delay}=require('node:timers/promises')
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'sessions-content-ui-'))
app.setPath('userData',profile);app.disableHardwareAcceleration()
const root=path.resolve(__dirname,'../bundled/harness-sessions')
const now=Date.now(),project={id:'codex:demo',name:'示例项目',roots:['C:/demo']}
const sessions=[
  {id:'a',title:'第一个会话',projectId:project.id,workspace:'C:/demo',updatedAt:now},
  {id:'b',title:'第二个会话',projectId:project.id,workspace:'C:/demo',updatedAt:now-1000}
]
const provider={id:'codex',name:'Codex',status:'ready',version:'test',cursor:null,projects:[project],sessions}
const message=id=>({role:'user',sourceId:id,blocks:[{text:'原文 '+id}]})
const digest=m=>createHash('sha256').update(JSON.stringify([m.role,m.sourceId,m.blocks.map(b=>b.text)])).digest('hex')
const handlers={},reads=[]
function emit(name,value){for(const win of BrowserWindow.getAllWindows())win.webContents.send('tool:'+name,value)}
ipcMain.handle('plugin',(_,method,...args)=>{
  if(method==='harness-list')return {projects:[project],providers:[provider]}
  if(method==='harness-recent')return null
  if(method==='harness-read'){
    reads.push(args[1])
    const rows=args[1]==='a'?Array.from({length:35},(_,i)=>({role:'user',sourceId:'a'+i,blocks:[{text:'第 '+i+' 条会话记录'}]})):[message(args[1])]
    return {messages:rows,cursor:null}
  }
  if(method==='harness-inspect')return {live:'unknown'}
  if(method==='locate')return sessions.find(s=>s.id===args[1])
  if(method==='list-view')return args[0]||'projects'
  if(method==='mode')return true
  if(method==='session-content-default'||method==='note-auto-sort'||method==='notebook')return handlers[method](null,...args)
  return null
})

app.whenReady().then(async()=>{
  await require(path.join(root,'electron/backend.cjs')).start({dir:profile,handle:(key,fn)=>handlers[key]=fn,emit})
  const initial=await handlers.notebook(null,'get',{provider:'codex',id:'b'})
  await handlers.notebook(null,'save',{provider:'codex',id:'b',title:'第二个会话',workspace:'C:/demo'},
    {revision:initial.revision,body:'会话笔记\n\n[回到原文](#source-f-'+digest(message('b'))+')'})
  nativeTheme.themeSource='dark'
  const win=new BrowserWindow({width:1440,height:800,show:false,webPreferences:{offscreen:true,backgroundThrottling:false,
    preload:path.resolve(__dirname,'../runtime/plugin-preload.cjs'),additionalArguments:['--desk-split=292']}})
  const wc=win.webContents,js=code=>wc.executeJavaScript(code).catch(e=>{console.error('UI expression:',code);throw e})
  const wait=async code=>{for(let i=0;i<120;i++){if(await js(code))return;await delay(50)}throw Error('Timed out: '+code)}
  const click=async selector=>{await wait('!!document.querySelector('+JSON.stringify(selector)+')');await js('document.querySelector('+JSON.stringify(selector)+').click()');await delay(80)}
  const select=async title=>{await wait(`Array.from(document.querySelectorAll('.session-row')).some(e=>e.textContent.includes(${JSON.stringify(title)}))`);await js(`Array.from(document.querySelectorAll('.session-row')).find(e=>e.textContent.includes(${JSON.stringify(title)})).click()`);await delay(100)}
  const key=async (code,modifiers=[])=>{wc.sendInputEvent({type:'keyDown',keyCode:code,modifiers});wc.sendInputEvent({type:'keyUp',keyCode:code,modifiers})}
  await win.loadFile(path.join(root,'dist/index.html'))
  await wait(`document.querySelectorAll('.session-row').length===2`)
  await select('第一个会话')
  await wait(`!document.querySelector('.session-reader')?.hidden && document.querySelector('.session-reader-scroll')?.textContent.includes('第 0 条会话记录')`)
  assert.deepEqual(reads,['a'],'content is visible by default')
  await js(`document.querySelector('.session-reader-scroll').scrollTop=400`);await delay(150)
  const scrollTop=await js(`document.querySelector('.session-reader-scroll').scrollTop`)
  await click('[aria-label="收起会话内容"]')
  await wait(`document.querySelector('.session-reader').hidden && !document.querySelector('.notebook').hidden`)
  assert.ok(await js(`document.activeElement?.matches('[aria-label="展开会话内容"]')`),'collapsing moves focus to the expand control')
  assert.ok(await js(`document.querySelector('.notebook-session-title').textContent==='第一个会话'`))
  assert.ok(await js(`(()=>{const a=document.querySelector('.reader-layout').getBoundingClientRect(),b=document.querySelector('.notebook').getBoundingClientRect();return Math.abs(a.width-b.width)<2})()`),'notebook fills the available reader space')
  await click('[aria-label="展开会话内容"]')
  await wait(`!document.querySelector('.session-reader').hidden`)
  assert.deepEqual(reads,['a'],'manual collapse retains the loaded transcript')
  assert.ok(await js(`Math.abs(document.querySelector('.session-reader-scroll').scrollTop-${scrollTop})<5`),'manual collapse preserves the reading position')
  await click('[aria-label="会话设置"]')
  await wait(`!!document.querySelector('[aria-label="默认显示会话内容"][aria-checked="true"]')`)
  await click('[aria-label="默认显示会话内容"]')
  await wait(`document.querySelector('.session-reader').hidden`)
  assert.equal(JSON.parse(fs.readFileSync(path.join(profile,'settings.json'),'utf8')).showSessionContent,false)
  await click('[aria-label="会话设置"]')
  await select('第二个会话')
  await wait(`document.querySelector('.session-reader').hidden && document.querySelector('.note-editor')?.textContent.includes('会话笔记')`)
  assert.deepEqual(reads,['a'],'a notes-first session does not read the transcript until opened')
  await click('#note-tab-details')
  await wait(`document.querySelector('#note-panel-details').textContent.includes('会话 ID')`)
  await click('#note-tab-note')
  await wait(`!!document.querySelector('.note-editor .original')`)
  if(process.env.SESSION_CONTENT_PREVIEW)fs.writeFileSync(process.env.SESSION_CONTENT_PREVIEW,(await wc.capturePage()).toPNG())
  await click('.note-editor .original')
  await wait(`!document.querySelector('.session-reader').hidden && document.querySelector('.session-reader-scroll')?.textContent.includes('原文 b')`)
  assert.deepEqual(reads,['a','b'],'jumping to an excerpt opens its transcript')
  await select('第二个会话')
  await wait(`document.querySelector('.session-reader').hidden`)
  await wait(`!!document.querySelector('.note-editor[data-readonly=false]')`)
  await wait(`!!document.querySelector('.note-editor .cm-content')`)
  await js(`document.querySelector('.note-editor .cm-content').focus()`)
  await wc.insertText('保留的草稿')
  await select('第一个会话')
  for(let i=0;i<100&&!(await handlers.notebook(null,'get',{provider:'codex',id:'b'})).body.includes('保留的草稿');i++)await delay(50)
  assert.ok((await handlers.notebook(null,'get',{provider:'codex',id:'b'})).body.includes('保留的草稿'),'switching sessions saves the edited note')
  await select('第二个会话')
  await wait(`document.querySelector('.session-reader').hidden`)
  await js(`document.querySelector('.session-search input').focus()`)
  await key('F6')
  await wait(`!document.querySelector('.session-reader').hidden && document.activeElement?.matches('.session-reader-scroll, .session-reader')`)
  await click('[aria-label="收起会话内容"]')
  await click('[title="收起右栏"]')
  await wait(`!document.querySelector('.session-reader').hidden && document.querySelector('.notebook').hidden`)
  win.setSize(760,680);await delay(100)
  await select('第一个会话')
  await wait(`document.querySelector('.session-reader').hidden && !document.querySelector('.notebook').hidden`)
  assert.ok(await js(`(()=>{const a=document.querySelector('.reader-layout').getBoundingClientRect(),b=document.querySelector('.notebook').getBoundingClientRect();return Math.abs(a.width-b.width)<2&&b.width>0})()`),'notes-first layout fits a narrow window')
  await click('[aria-label="展开会话内容"]')
  await wait(`!document.querySelector('.session-reader').hidden && document.querySelector('.notebook').hidden`)
  const beforeReload=reads.length
  await wc.reload()
  await wait(`document.querySelectorAll('.session-row').length===2`)
  await select('第二个会话')
  await wait(`document.querySelector('.session-reader').hidden && !document.querySelector('.notebook').hidden`)
  assert.equal(reads.length,beforeReload,'setting persists across UI reloads')
  wc.send('tool:external-session',{agent:'codex',id:'a'})
  await wait(`document.querySelector('.notebook-session-title')?.textContent==='第一个会话' && document.querySelector('.session-reader').hidden`)
  await js(`document.querySelector('.session-search input').focus()`);await key('F6')
  await wait(`!document.querySelector('.session-reader').hidden && document.activeElement?.matches('.session-reader-scroll, .session-reader')`)
  wc.send('tool:project',{fromTray:true,agent:'codex',id:'b'})
  await wait(`document.querySelector('.notebook-session-title')?.textContent==='第二个会话' && document.querySelector('.session-reader').hidden`)
  const second=new BrowserWindow({width:1260,height:750,show:false,webPreferences:{offscreen:true,backgroundThrottling:false,
    preload:path.resolve(__dirname,'../runtime/plugin-preload.cjs'),additionalArguments:['--desk-split=292']}})
  await second.loadFile(path.join(root,'dist/index.html'))
  const js2=code=>second.webContents.executeJavaScript(code)
  for(let i=0;i<120&&!await js2(`document.querySelectorAll('.session-row').length===2`);i++)await delay(50)
  await js2(`Array.from(document.querySelectorAll('.session-row')).find(e=>e.textContent.includes('第一个会话')).click()`)
  for(let i=0;i<120&&!await js2(`document.querySelector('.session-reader')?.hidden`);i++)await delay(50)
  assert.ok(await js2(`document.querySelector('.session-reader')?.hidden`),'a second window uses the same setting')
  await click('[aria-label="会话设置"]')
  assert.equal(await js(`document.querySelector('[aria-label="默认显示会话内容"]').ariaChecked==='true'`),false)
  await click('[aria-label="默认显示会话内容"]')
  await wait(`!document.querySelector('.session-reader').hidden && document.querySelector('.notebook').hidden`)
  for(let i=0;i<120&&!await js2(`document.querySelector('.session-reader') && !document.querySelector('.session-reader').hidden`);i++)await delay(50)
  assert.ok(await js2(`document.querySelector('.session-reader') && !document.querySelector('.session-reader').hidden`),'setting changes propagate to the other window')
  assert.equal(JSON.parse(fs.readFileSync(path.join(profile,'settings.json'),'utf8')).showSessionContent,true)
  console.log('Content default, expand/collapse, source jumps, keyboard, narrow layout and persistence passed')
  second.destroy();win.destroy();app.exit(0)
}).catch(error=>{console.error(error);app.exit(1)})
