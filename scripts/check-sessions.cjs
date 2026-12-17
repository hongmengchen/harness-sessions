const {app, BrowserWindow, ipcMain, nativeTheme} = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), os = require('node:os')
const {setTimeout:delay}=require('node:timers/promises')
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'sessions-jstest-'))
app.setPath('userData',profile)
app.disableHardwareAcceleration()
const root=path.resolve(__dirname,'../bundled/harness-sessions')
const agentNames=['codex','claude','antigravity']
const source = (id,n)=>({id, status:'ready', version:'1.0',name:['Codex','Claude Code','Antigravity'][agentNames.indexOf(id)], cursor:null,sessions:Array.from({length:n},(_,i)=>({
  title:['开发工具与插件','桌面端性能测试','整理项目文档','新建应用界面','更新发布工作流','跨项目搜索','支持工作树会话','项目待办'][(i+2*agentNames.indexOf(id))%8],
  updatedAt:Date.now()-i*360000-agentNames.indexOf(id)*60000,id:id+i,projectId:id+(i<5?':demo':':other'),workspace:i<5?'C:\\demo':'C:\\worktrees\\repo'
}))})
const catalog={projects:[{id:'demo',name:'demo',roots:['C:\\demo']},{id:'other',name:'repo',roots:['C:\\repo']}],providers:agentNames.map((id,i)=>source(id,[35,9,8][i]))}
for(const p of catalog.providers){
 p.projects=catalog.projects.map(proj=>({...proj,id:p.id+':'+proj.id,name:p.id+' '+proj.name}))
}
catalog.projects=catalog.providers.flatMap(p=>p.projects)
const notes=require(path.join(root,'electron/notebook.cjs')).notebook(profile,(name,value)=>{
 for(const w of BrowserWindow.getAllWindows())w.webContents.send('tool:'+name,value)
})
let reads=0, externalLocated=false
ipcMain.handle('plugin',async (_,method,agent,id,cursor,final,direction)=> {
 if(method==='notebook')return notes(agent,id,cursor)
 if(method==='harness-list')return {...catalog,providers:catalog.providers
    .filter(p=>agent!=='archived'||p.id!=='antigravity')
    .map(p=>({...p,sessions:p.sessions.filter(s=>!!s.archived===(agent==='archived'))}))}
 if(method==='harness-change'){
  const p=catalog.providers.find(p=>p.id===agent)
  const session=p.sessions.find(s=>s.id===id)
  assert.equal(session.updatedAt,final)
  if(cursor==='delete')p.sessions=p.sessions.filter(s=>s!==session)
  else session.archived=cursor==='archive'
  _.sender.send('tool:session-changed',{provider:agent,id,action:cursor})
  return true
 }
 if(method==='codex-hooks'||method==='claude-hooks'){
   const result={present:agent==='install',changed:agent!=='status'}
   if(result.changed)_.sender.send('tool:'+method,result)
   return result
 }
 if(method==='list-view')return agent||'projects'
 if(method==='mode')return true
 if(method==='locate'){
  if(agent==='antigravity'&&id==='antigravity1'){await delay(250);externalLocated=true}
  return catalog.providers.find(p=>p.id===agent)?.sessions.find(s=>s.id===id)
 }
 if(method==='harness-read'){
  if(agent==='antigravity'&&id==='antigravity1'&&!externalLocated)throw Error('session read before locate finished')
  assert.equal(direction,'latest')
  reads++
  const messages=Array.from({length:18},(_,i)=>({role:i%2?'assistant':'user',blocks:[{text:(cursor?'Earlier':agent+' Example')+' '+i}]}))
  return {messages,cursor:cursor===null?100:null}
 }
 if(method==='harness-inspect')return {live:'unknown'}
 return null
})
app.whenReady().then(async()=>{
 nativeTheme.themeSource='dark'
 const pendingWin=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,preload:path.resolve(__dirname,'../runtime/plugin-preload.cjs')}})
 await pendingWin.loadURL('data:text/html,<body>Ready</body>')
 pendingWin.webContents.send('tool:external-session',{agent:'codex',id:'first'})
 pendingWin.webContents.send('tool:external-session',{agent:'claude',id:'last'})
 await delay(50)
 await pendingWin.webContents.executeJavaScript('window.desk.on("external-session", v=>{ window.receivedExternal=v }); true')
 await delay(50)
 assert.deepEqual(await pendingWin.webContents.executeJavaScript('window.receivedExternal'),{agent:'claude',id:'last'})
 const win=new BrowserWindow({width:980,height:740,show:false,webPreferences:{offscreen:true,preload:path.resolve(__dirname,'../runtime/plugin-preload.cjs'),backgroundThrottling:false,additionalArguments:['--desk-split=292']}})
 pendingWin.destroy()
 const wc=win.webContents, js=script=>wc.executeJavaScript(script).catch(e=>{console.error('UI test expression',script);throw e})
 await win.loadFile(path.join(root,'dist/index.html'))
 async function wait(query){
   for(let i=0;i<70;i++){if(await js(query))return;await delay(50)}
   throw Error(query)
 }
 const text=selector=>'document.querySelector('+JSON.stringify(selector)+')?.textContent'
 const click=async selector=>{await js('document.querySelector('+JSON.stringify(selector)+').click()');await delay(90)}
 await wait(text('.session-list-footer')+'?.includes("52 条")')
 wc.send('tool:project',{project:'C:\\repo',initial:true})
 await wait(text('.session-scope')+'?.includes("全部项目")')
 await wait('[...document.querySelectorAll(".agent-logo")].every(i=>i.complete && i.naturalWidth>0)')
 if(process.env.SESSION_PREVIEW){
   await delay(500)
   fs.writeFileSync(process.env.SESSION_PREVIEW,(await wc.capturePage()).resize({width:960}).toPNG())
 }
 await click('[aria-label="Codex"]')
 assert.ok(await js(text('.session-list-footer')+'?.includes("35 条")'))
 assert.equal(await js('document.querySelectorAll(".session-group .session-row").length'),10)
 assert.ok(await js('[...document.querySelectorAll(".agent-logo")].every(i=>i.complete && i.naturalWidth>0)'))

 await wait(text('.codex-hooks button')+'?.includes("安装")')
 await click('.codex-hooks button')
 await wait(text('.codex-hooks')+'?.includes("/hooks")')
 await click('.codex-hooks button')
 await wait(text('.codex-hooks')+'?.includes("已移除")')
 await click('.session-scope button:last-child')
 assert.ok(await js(text('.session-list-footer')+'?.includes("30 条")'))
 await click('.session-expand')
 assert.equal(await js('document.querySelectorAll(".session-group .session-row").length'),30)
 await click('.session-scope button')
 for(const provider of ['Claude Code','Antigravity','Codex','Antigravity']){
   await click('[aria-label="'+provider+'"]')
   const names=await js('Array.from(document.querySelectorAll(".session-project strong"),el=>el.textContent)')
   const prefix=provider.split(' ')[0].toLowerCase()
   assert.deepEqual(names,[prefix+' demo',prefix+' repo'])
 }
 await click('.session-views button:last-child')
 assert.equal(await js('document.querySelectorAll(".session-recent button").length'),8)
 assert.equal(await js('document.querySelectorAll(".session-project").length'),0)
 wc.send('tool:project',{fromTray:true,agent:'antigravity',id:'antigravity0'})
 await wait('document.querySelector(".session-recent [aria-current=true]") !== null')
 await click('.session-recent button')
 await wait(text('.session-reader-scroll')+'?.includes("antigravity Example")')
 await delay(150)
 assert.equal(reads,1)
 assert.ok(await js('(()=>{const el=document.querySelector(".session-reader-scroll");return el.scrollTop>0 && el.scrollHeight-el.clientHeight-el.scrollTop<2})()'))
 await js('document.querySelector(".session-reader-scroll").scrollTop=0')
 const top=await js('document.querySelector("article.session-message").getBoundingClientRect().top')
 await click('.history-prepend button')
 await wait(text('.session-reader-scroll')+'?.includes("Earlier 0")')
 assert.equal(reads,2)
 assert.ok(await js('Math.abs(document.querySelectorAll("article.session-message")[18].getBoundingClientRect().top-'+top+')<2'))
 await click('.session-views button:first-child')
 assert.equal(await js('document.querySelectorAll(".session-row[aria-current=true]").length'),1)
 assert.ok(await js(text('.session-reader-scroll')+'?.includes("antigravity Example")'))
 await click('.harness-provider')
 wc.send('tool:session-view','recent')
 await wait('document.querySelectorAll(".session-recent time").length===52')
 assert.ok(await js('Array.from(document.querySelectorAll(".session-recent time"),e=>Date.parse(e.dateTime)).every((v,i,a)=>i===0||a[i-1]>=v)'))
 if(process.env.SESSION_PREVIEW){
   await delay(260)
   fs.writeFileSync(process.env.SESSION_PREVIEW.replace('.png','-recent.png'),(await wc.capturePage()).resize({width:960}).toPNG())
 }
 for(const width of [215,246,292,378]){
   await js('document.documentElement.style.setProperty("--split","'+width+'px")')
   assert.ok(await js('[".harness-providers",".session-list-scroll",".session-scope",".session-views",".session-row"].every(s=>{const e=document.querySelector(s);return e.scrollWidth<=e.clientWidth+1})'),'Overflow at '+width)
 }
 await click('[aria-label="Antigravity"]')
 nativeTheme.themeSource='light'
 await js('const input=document.querySelector("input");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,"工作树");input.dispatchEvent(new Event("input",{bubbles:true}))')
 await wait(text('.session-list-footer')+'?.includes("匹配 1 条")')
 await click('.session-recent button')
 await wait(text('.session-reader-controls')+'?.includes("如何删除")')
 assert.equal(await js('document.querySelector(".session-delete")'),null)
 await click('[aria-label="Codex"]')
 await click('.session-recent button')
 await wait(text('.session-reader-controls')+'?.includes("归档")')
 assert.equal(await js('document.querySelector(".session-delete")'),null)
 for(const action of ['restore','delete']){
   await click('.session-reader-controls .session-updated')
   await wait(text('.session-list-footer')+'?.includes("34 条")')
   await click('[aria-label="已归档"]')
   await wait(text('.session-list-footer')+'?.includes(" 1 条")')
   await click('.session-recent button')
   await wait(text('.session-reader-controls')+'?.includes("永久删除")')
   await click(action==='restore'?'.session-reader-controls .session-updated':'.session-delete')
   await wait(text('.session-list-footer')+'?.includes(" 0 条")')
   await click('[aria-label="返回本机会话"]')
   await wait(text('.session-list-footer')+'?.includes("'+(action==='restore'?35:34)+' 条")')
   await click('.session-recent button')
 }
 await click('[aria-label="已归档"]')
 const jump=()=>wc.send('tool:project',{agent:'claude',id:'claude3',fromPet:true,fromTray:true})
 jump()
 await wait(text('.session-reader-scroll')+'?.includes("claude Example")')
 await wait('!!document.querySelector(".codex-hooks button:not([disabled])")')
 const before=reads
 jump()
 await wait(text('.session-reader-scroll')+'?.includes("claude Example")')
 for(let i=0;i<40&&reads===before;i++)await delay(50)
 assert(reads>before,'second click must open the latest page')
 wc.send('tool:external-session',{agent:'antigravity',id:'antigravity1'})
 await wait(text('.session-reader-scroll')+'?.includes("antigravity Example")')
 win.setSize(1460,850)
 nativeTheme.themeSource='dark'
 await click('[title="笔记与详情"]')
 await wait('!!document.querySelector(".note-empty")')
 await click('.note-empty')
 const write=async value=>js('(()=>{const x=document.querySelector(".notebook textarea");Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(x,'+JSON.stringify(value)+');x.dispatchEvent(new Event("input",{bubbles:true}))})()')
 await write('## 阶段决定\n\n先做本地验证，审查前不合并。\n\n[ ] 核对凭据\n- [x] 完成第一步')
 await click('.note-tools button:last-child')
 await wait('document.querySelectorAll(".note-task input").length===2')
 await wait(text('.notebook footer')+'?.includes("已保存")')
 await click('.session-message.assistant .message-excerpt button')
 await wait('!!document.querySelector(".original")')
 await wait(text('.notebook footer')+'?.includes("已保存")')
 if(process.env.SESSION_PREVIEW){
   await delay(300)
   fs.writeFileSync(process.env.SESSION_PREVIEW.replace('.png','-notes.png'),(await wc.capturePage()).toPNG())
 }
 await click('.original')
 await wait(text('.source-status')+'?.includes("返回阅读位置")')
 await click('.source-status button')
 await click('.todo-toggle')
 await wait(text('.note-results')+'?.includes("核对凭据")')
 await click('.note-results input')
 await wait('document.querySelectorAll(".note-task input:checked").length===2')
 await wait('document.querySelectorAll(".note-results input").length===0')
 await click('.note-task input')
 await wait('document.querySelectorAll(".note-results input").length===1')
 await click('[title="收起右栏"]')
 wc.send('tool:project',{agent:'antigravity',id:'antigravity1',fromPet:true,fromTray:true,focusNote:true})
 await wait('!!document.querySelector(".notebook:not([hidden]) .note-task")')
 await click('.note-tools button:last-child')
 const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
 await js("(()=>{const dt=new DataTransfer();dt.items.add(new File([Uint8Array.from(atob('"+png+"'),c=>c.charCodeAt(0))],'shot.png',{type:'image/png'}));document.querySelector('.notebook textarea').dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}))})()")
 await wait('document.querySelector(".notebook textarea").value.includes("assets/")')
 await click('.note-tools button:last-child')
 await wait('document.querySelector(".note-preview img")?.naturalWidth===1')
 await click('.note-tools button:last-child')
 await write('快速切换会话')
 wc.send('tool:external-session',{agent:'claude',id:'claude3'})
 await wait(text('.session-reader-scroll')+'?.includes("claude Example")')
 await wait('!!document.querySelector(".note-empty")')
 wc.send('tool:external-session',{agent:'antigravity',id:'antigravity1'})
 await wait(text('.note-preview')+'?.includes("快速切换会话")')
 await js("(()=>{const x=document.querySelector('.session-search input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(x,'快速切换');x.dispatchEvent(new Event('input',{bubbles:true}))})()")
 await wait('document.querySelectorAll(".note-results button").length===1')
 await click('.note-results button')
 await wait(text('.note-preview')+'?.includes("快速切换会话")')
 console.log('Session UI: passed')
 app.exit(0)
}).catch(e=>{console.error(e);app.exit(1)})
