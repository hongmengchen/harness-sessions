const {app,BrowserWindow,ipcMain}=require('electron')
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {setTimeout:delay}=require('node:timers/promises')
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'sessions-pin-ui-'))
app.setPath('userData',profile);app.disableHardwareAcceleration()
const root=path.resolve(__dirname,'../bundled/harness-sessions')
const now=Date.now(),project={id:'codex:demo',name:'示例项目',roots:['C:/demo']},other={id:'claude:demo',name:'另一个项目',roots:['C:/other']}
const first={provider:'codex',id:'a',title:'共享旧会话',workspace:'C:/demo',projectId:project.id,updatedAt:now-5000}
const second={provider:'claude',id:'b',title:'共享新会话',workspace:'C:/other',projectId:other.id,updatedAt:now-1000}
const text={provider:'codex',id:'c',title:'只有正文',workspace:'C:/demo',projectId:project.id,updatedAt:now-2000}
const done={provider:'codex',id:'d',title:'已完成待办',workspace:'C:/demo',projectId:project.id,updatedAt:now-3000}
const normal={provider:'codex',id:'n',title:'普通会话',workspace:'C:/demo',projectId:project.id,updatedAt:now}
const side={provider:'codex',id:'s',title:'关联侧聊',workspace:'C:/demo',projectId:project.id,parentId:'a',relationKind:'side',updatedAt:now-6000}
const manual={provider:'codex',id:'p',title:'原生置顶',workspace:'C:/demo',projectId:project.id,pin:0,updatedAt:now-4000}
const providers=[
  {id:'codex',name:'Codex',status:'ready',version:'test',cursor:null,projects:[project],sessions:[first,text,done,normal,side,manual]},
  {id:'claude',name:'Claude Code',status:'ready',version:'test',cursor:null,projects:[other],sessions:[second]}
]
const methods={}
function emit(name,value){for(const win of BrowserWindow.getAllWindows())win.webContents.send('tool:'+name,value)}
ipcMain.handle('plugin',(_,method,...args)=>{
  if(method==='harness-list')return {projects:[project,other],providers}
  if(method==='harness-recent')return null
  if(method==='harness-read')return {messages:[],cursor:null}
  if(method==='harness-inspect')return {live:'unknown'}
  if(method==='mode')return true
  if(['notebook','note-pin','note-auto-sort','session-content-default','list-view'].includes(method))return methods[method](null,...args)
  return null
})

app.whenReady().then(async()=>{
  await require(path.join(root,'electron/backend.cjs')).start({dir:profile,handle:(key,fn)=>methods[key]=fn,emit})
  const note=async(action,session,data)=>methods.notebook(null,action,session,data)
  async function save(session,body){const blank=await note('get',session);return note('save',session,{revision:blank.revision,body})}
  const shared=await save(first,'- [ ] 共享任务')
  await note('link',first,{revision:shared.revision,other:second})
  await save(text,'只有正文')
  await save(done,'- [x] 完成的任务')
  async function open(){
    const win=new BrowserWindow({width:1200,height:750,show:false,webPreferences:{offscreen:true,backgroundThrottling:false,
      preload:path.resolve(__dirname,'../runtime/plugin-preload.cjs'),additionalArguments:['--desk-split=292']}})
    await win.loadFile(path.join(root,'dist/index.html'))
    return win
  }
  const firstWin=await open(),secondWin=await open()
  const js=(win,code)=>win.webContents.executeJavaScript(code).catch(e=>{console.error('UI expression:',code);throw e})
  const wait=async(win,code)=>{for(let i=0;i<120;i++){if(await js(win,code))return;await delay(50)}throw Error('Timed out: '+code)}
  const click=async(win,selector)=>{await wait(win,`!!document.querySelector(${JSON.stringify(selector+':not(:disabled)')})`);await js(win,`document.querySelector(${JSON.stringify(selector)}).click()`);await delay(100)}
  const pins=win=>js(win,`[...document.querySelectorAll('.session-pinned .session-row strong')].map(e=>e.textContent)`)
  const titles=expected=>`JSON.stringify([...document.querySelectorAll('.session-pinned .session-row strong')].map(e=>e.textContent))===${JSON.stringify(JSON.stringify(expected))}`
  await wait(firstWin,`[...document.querySelectorAll('.session-row strong')].some(e=>e.textContent==='普通会话')`)
  assert.deepEqual(await pins(firstWin),[],'pinning is off by default')
  await click(firstWin,'[aria-label="会话设置"]')
  assert.equal(await js(firstWin,`!!document.querySelector('[aria-label="仅置顶含未完成待办的会话"]')`),false)
  await js(firstWin,`document.querySelector('[aria-label="置顶有笔记的会话"]').focus()`)
  firstWin.webContents.sendInputEvent({type:'keyDown',keyCode:'Space'})
  firstWin.webContents.sendInputEvent({type:'keyUp',keyCode:'Space'})
  await wait(firstWin,titles(['共享新会话','只有正文','已完成待办','共享旧会话']))
  assert.ok(await js(firstWin,`document.querySelector('.session-settings').open`),'keyboard toggling keeps the settings open')
  assert.equal(await js(firstWin,`document.querySelectorAll('.session-row strong').length`),7,'pinned sessions are moved, not duplicated')
  assert.ok(await js(firstWin,`[...document.querySelectorAll('.session-project')].some(e=>e.textContent.includes('已置顶'))`),'native pins remain available')
  await click(firstWin,'[aria-label="仅置顶含未完成待办的会话"]')
  await wait(firstWin,titles(['共享新会话','共享旧会话']))
  await click(firstWin,'[aria-label="共享笔记只置顶一个会话"]')
  await wait(firstWin,titles(['共享新会话']))
  await click(secondWin,'[aria-label="会话设置"]')
  await wait(secondWin,`document.querySelector('[aria-label="共享笔记只置顶一个会话"]')?.ariaChecked==='true'`)
  await wait(secondWin,titles(['共享新会话']))
  await click(firstWin,'[aria-label="会话设置"]')
  await click(firstWin,'[aria-label="Codex"]')
  await wait(firstWin,titles(['共享旧会话']))
  await click(firstWin,'[aria-label="按 Harness 筛选"] button:first-child')
  await wait(firstWin,titles(['共享新会话']))
  first.updatedAt=now+1000
  firstWin.webContents.send('tool:session-changed',{provider:'codex',id:'refresh-only',action:'unarchive'})
  await wait(firstWin,titles(['共享旧会话']))
  await click(firstWin,'[aria-label="最近更新"]')
  await wait(firstWin,titles(['共享旧会话']))
  assert.ok(await js(firstWin,`[...document.querySelectorAll('.session-row strong')].some(e=>e.textContent==='关联侧聊')`),'related sessions stay available')
  const current=await note('get',first)
  await note('toggle',first,{revision:current.revision,noteId:current.noteId,pos:current.items[0].pos})
  await wait(firstWin,`!document.querySelector('.session-pinned')`)
  await click(secondWin,'[aria-label="置顶有笔记的会话"]')
  await click(firstWin,'[aria-label="会话设置"]')
  await wait(firstWin,`document.querySelector('[aria-label="置顶有笔记的会话"]').ariaChecked==='false'`)
  assert.equal(await js(firstWin,`!!document.querySelector('[aria-label="共享笔记只置顶一个会话"]')`),false,'child options hide with the parent')
  await click(firstWin,'[aria-label="置顶有笔记的会话"]')
  await wait(firstWin,`document.querySelector('[aria-label="仅置顶含未完成待办的会话"]')?.ariaChecked==='true' && document.querySelector('[aria-label="共享笔记只置顶一个会话"]')?.ariaChecked==='true'`)
  await click(firstWin,'[aria-label="仅置顶含未完成待办的会话"]')
  await wait(firstWin,titles(['共享旧会话','只有正文','已完成待办']))
  firstWin.setSize(700,460);await delay(200)
  assert.ok(await js(firstWin,`(()=>{const r=document.querySelector('.session-settings-panel').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight})()`),'settings fit a short, narrow window')
  const saved=JSON.parse(fs.readFileSync(path.join(profile,'settings.json'),'utf8'))
  assert.deepEqual(saved.notePin,{enabled:true,pendingOnly:false,onePerNote:true})
  if(process.env.SESSION_PIN_PREVIEW)fs.writeFileSync(process.env.SESSION_PIN_PREVIEW,(await firstWin.webContents.capturePage()).toPNG())
  console.log('Note pin settings, both views, shared-session selection and cross-window updates passed')
  firstWin.destroy();secondWin.destroy();app.exit(0)
}).catch(error=>{console.error(error);app.exit(1)})
