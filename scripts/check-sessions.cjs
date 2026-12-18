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
let autoSort=true
const notes=require(path.join(root,'electron/notebook.cjs')).notebook(profile,(name,value)=>{
 for(const w of BrowserWindow.getAllWindows())w.webContents.send('tool:'+name,value)
},()=>autoSort)
let reads=0, saves=0, saveDelay=0, externalLocated=false, assetReads=0, openedProject=null
ipcMain.handle('plugin',async (_,method,agent,id,cursor,final,direction)=> {
 if(method==='open-project'){openedProject=[agent,id];return}
 if(method==='notebook'){
  if(agent==='asset')assetReads++
  if(agent==='save'){
   saves++
   if(saveDelay){const ms=saveDelay;saveDelay=0;await delay(ms)}
  }
  return notes(agent,id,cursor)
 }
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
 if(method==='note-auto-sort'){
  if(typeof agent==='boolean'){
   autoSort=agent
   for(const w of BrowserWindow.getAllWindows())w.webContents.send('tool:note-auto-sort',autoSort)
  }
  return autoSort
 }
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
 await click('.session-views [aria-label="最近更新"]')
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
 await js('const input=document.querySelector(".session-search input");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,"工作树");input.dispatchEvent(new Event("input",{bubbles:true}))')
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
 await click('[aria-label="更多操作"]')
 await js(`Array.from(document.querySelectorAll('.session-reader-controls button')).find(b=>b.textContent==='在终端中打开').click()`)
 await delay(50)
 assert.deepEqual(openedProject,['C:\\demo','terminal'])
 await click('[title="笔记与详情"]')
 await wait('!!document.querySelector(".note-empty")')
 await click('.note-empty')
 await wait('!!document.querySelector(".note-editor .cm-content")')
 const noteSession={provider:'antigravity',id:'antigravity1'}
 const press=async(key,modifiers=[])=>{
   wc.sendInputEvent({type:'keyDown',keyCode:key,modifiers})
   wc.sendInputEvent({type:'keyUp',keyCode:key,modifiers})
 }
 const write=async value=>{
   await js('document.querySelector(".note-editor .cm-content").focus()')
   await press('A',['control'])
   await delay(40)
   await wc.insertText(value)
 }
 // Read mode keeps a clicked Markdown location without permitting typing.
 const caretNote='开头\n\n前缀 **重点文字** 后缀\n\n- [ ] 任务'
 await write(caretNote)
 await press('S',['control'])
 for(let i=0;i<70&&(await notes('get',noteSession)).body!==caretNote;i++)await delay(50)
 await click('.note-tools button:last-child')
 await wait('!!document.querySelector(".note-preview [data-note-from]")')
 const caretPoint=await js(`(()=>{
   const span=[...document.querySelectorAll('.note-preview [data-note-from]')].find(el=>el.textContent==='重点文字')
   span.scrollIntoView({block:'center'});const range=document.createRange()
   range.setStart(span.firstChild,2);range.setEnd(span.firstChild,3)
   const r=range.getBoundingClientRect();return {x:Math.round(r.left+1),y:Math.round(r.top+r.height/2)}
 })()`)
 wc.sendInputEvent({type:'mouseMove',...caretPoint})
 wc.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...caretPoint})
 wc.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...caretPoint})
 await wait('!!document.querySelector("[data-note-caret]")')
 assert.ok(await js('document.activeElement.matches(".note-scroll")'),'click focuses the read-only note')
 assert.ok(await js(`(()=>{const r=document.querySelector('[data-note-caret]').getBoundingClientRect();return Math.abs(r.left-${caretPoint.x})<5&&r.height>0})()`),'read-only caret appears at the clicked character')
 if(process.env.SESSION_PREVIEW)fs.writeFileSync(process.env.SESSION_PREVIEW.replace('.png','-read-caret.png'),(await wc.capturePage()).toPNG())
 await wc.insertText('不可修改')
 await delay(300)
 assert.equal((await notes('get',noteSession)).body,caretNote,'typing in read mode does not change the note')
 assert.ok(!await js(`document.querySelector('.note-preview').textContent.includes('不可修改')`),'read mode does not mutate the displayed text')
 await js(`document.querySelector('.note-scroll').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,isComposing:true,bubbles:true}))`)
 assert.ok(await js(`!!document.querySelector('.note-preview')`),'composition does not trigger the editing shortcut')
 await press('Enter',['control'])
 await wait('document.activeElement?.classList.contains("cm-content")')
 await wc.insertText('★')
 await press('S',['control'])
 for(let i=0;i<70&&(await notes('get',noteSession)).body===caretNote;i++)await delay(50)
 assert.equal((await notes('get',noteSession)).body,caretNote.replace('重点文字','重点★文字'),'editing resumes at the clicked rendered position')
 for(const test of [
   {body:'转义 \\* 与 &amp; 中文字符',rendered:'转义 * 与 & 中文字符',before:'文字'},
   {body:'普通 😀中文落点',rendered:'普通 😀中文落点',before:'文'},
   {body:'说明\n\n```js\nconst value = 42\n```',rendered:'const value = 42',before:'lue'},
   {body:'代码\n\n```js\nconst s = "\\* &amp;"\n```',rendered:'const s = "\\* &amp;"',before:'amp;'},
   {body:Array.from({length:40},(_,i)=>'段落 '+i).join('\n\n')+'\n\n长文末尾定位',rendered:'长文末尾定位',before:'定位'}
 ]){
   await write(test.body);await press('S',['control'])
   for(let i=0;i<70&&(await notes('get',noteSession)).body!==test.body;i++)await delay(50)
   await click('.note-tools button:last-child')
   await wait('!!document.querySelector(".note-preview [data-note-from]")')
   const point=await js(`(()=>{
     const span=[...document.querySelectorAll('.note-preview [data-note-from]')].find(el=>el.textContent.includes(${JSON.stringify(test.rendered)}))
     span.scrollIntoView({block:'center'});const index=span.textContent.indexOf(${JSON.stringify(test.before)})
     const range=document.createRange();range.setStart(span.firstChild,index);range.setEnd(span.firstChild,index+1)
     const r=range.getBoundingClientRect();return {x:Math.round(r.left+1),y:Math.round(r.top+r.height/2)}
   })()`)
   wc.sendInputEvent({type:'mouseMove',...point})
   wc.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point})
   wc.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point})
   await wait('!!document.querySelector("[data-note-caret]")')
   assert.ok(await js(`(()=>{const r=document.querySelector('[data-note-caret]').getBoundingClientRect();return Math.abs(r.left-${point.x})<5&&Math.abs(r.top-${point.y})<30})()`),'caret stays at the clicked position when scrolled')
   await press('Enter',['control']);await wait('document.activeElement?.classList.contains("cm-content")')
   await wc.insertText('★');await press('S',['control'])
   for(let i=0;i<70&&(await notes('get',noteSession)).body===test.body;i++)await delay(50)
   assert.equal((await notes('get',noteSession)).body,test.body.replace(test.before,'★'+test.before),'source position survives Markdown rendering: '+test.body)
 }
 await write('## 阶段决定\n\n先做 **本地验证**，审查前不合并。\n\n[ ] 核对凭据\n\n- [x] 完成第一步\n\n> - [ ] 引用中的示例\n\n```md\n- [ ] 代码中的示例\n```\n\n| 阶段 | 状态 |\n| --- | --- |\n| 设计 | 待办 |')
 const savesBeforeShortcut=saves
 await press('S',['control'])
 for(let i=0;i<10&&saves===savesBeforeShortcut;i++)await delay(10)
 assert.ok(saves>savesBeforeShortcut,'Ctrl+S starts the save without waiting for the debounce')
 await wait('!!document.querySelector(".cm-heading--2") && !!document.querySelector(".cm-strong")')
 await wait('document.querySelectorAll(".cm-task-checkbox").length===2')
 assert.ok(await js('document.querySelector(".cm-task-checkbox").getAttribute("aria-label").includes("核对凭据")'))
 await click('.cm-task-checkbox')
 await wait('document.querySelectorAll(".cm-task-checkbox:checked").length===2')
 await click('.cm-task-checkbox')
 await wait('document.querySelectorAll(".cm-task-checkbox:checked").length===1')
 await wait(`!!document.querySelector(".cm-table-widget td[data-row='1'][data-col='1']")`)
 await wait(text('.notebook footer')+'?.includes("已保存")')
 assert.match((await notes('get',noteSession)).body,/- \[ \] 核对凭据/)
 // A table cell keeps an in-flight edit outside the CodeMirror document.
 // Ctrl+S and the automatic save must include that edit without losing focus.
 await js(`(()=>{
   const el=document.querySelector('.cm-table-widget td[data-row="1"][data-col="1"]')
   const r=el.getBoundingClientRect(), props={button:0,bubbles:true,clientX:r.left+5,clientY:r.top+5}
   el.dispatchEvent(new MouseEvent('mousedown',props));window.dispatchEvent(new MouseEvent('mouseup',props))
 })()`)
 await wait('!!document.querySelector(".cm-table-widget td[contenteditable]")')
 await js(`(()=>{const el=document.querySelector('.cm-table-widget td[contenteditable]');el.textContent='已验证';el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText'}))})()`)
 const beforeTableSave=saves
 await press('S',['control'])
 for(let i=0;i<10&&saves===beforeTableSave;i++)await delay(10)
 assert.ok(saves>beforeTableSave,'Ctrl+S commits an active table cell')
 for(let i=0;i<70&&!(await notes('get',noteSession)).body.includes('已验证');i++)await delay(50)
 assert.match((await notes('get',noteSession)).body,/\| 设计 \| 已验证 \|/)
 assert.ok(await js('document.activeElement.matches(".cm-table-widget td[contenteditable]")'),'saving preserves table focus')
 await js(`(()=>{const el=document.querySelector('.cm-table-widget td[contenteditable]');el.textContent='已自动保存';el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText'}))})()`)
 for(let i=0;i<70&&!(await notes('get',noteSession)).body.includes('已自动保存');i++)await delay(50)
 assert.match((await notes('get',noteSession)).body,/已自动保存/)
 assert.ok(await js('document.activeElement.matches(".cm-table-widget td[contenteditable]")'),'automatic save preserves table focus')
 await js(`(()=>{const el=document.querySelector('.cm-table-widget td[contenteditable]');el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));el.textContent='中文输入';el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertCompositionText',isComposing:true}))})()`)
 await delay(350)
 assert.match((await notes('get',noteSession)).body,/已自动保存/,'do not commit a table cell during IME composition')
 await js(`document.querySelector('.cm-table-widget td[contenteditable]').dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}))`)
 for(let i=0;i<70&&!(await notes('get',noteSession)).body.includes('中文输入');i++)await delay(50)
 assert.match((await notes('get',noteSession)).body,/中文输入/,'save resumes after IME composition')
 const contrast=async()=>{
   const [fg,bg]=await js(`(()=>{const s=getComputedStyle(document.querySelector('.cm-table-widget th'));return [s.color,s.backgroundColor]})()`)
   const luminance=color=>{
     const rgb=color.match(/[\d.]+/g).slice(0,3).map(Number).map(c=>c/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4)
     return .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2]
   }
   const a=luminance(fg),b=luminance(bg)
   return (Math.max(a,b)+.05)/(Math.min(a,b)+.05)
 }
 assert.ok(await contrast()>=4.5,'dark table headers remain readable')
 nativeTheme.themeSource='light'
 await delay(100)
 assert.ok(await contrast()>=4.5,'light table headers remain readable')
 nativeTheme.themeSource='dark'
 await delay(100)
 if(process.env.SESSION_PREVIEW){
   await delay(250)
   fs.writeFileSync(process.env.SESSION_PREVIEW.replace('.png','-editor.png'),(await wc.capturePage()).toPNG())
 }
 await js(`(()=>{const el=document.querySelector('.cm-table-widget td[contenteditable]');el.textContent='切换后保留';el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText'}))})()`)
 wc.send('tool:external-session',{agent:'claude',id:'claude3'})
 await wait(text('.session-reader-scroll')+'?.includes("claude Example")')
 for(let i=0;i<70&&!(await notes('get',noteSession)).body.includes('切换后保留');i++)await delay(50)
 assert.match((await notes('get',noteSession)).body,/切换后保留/,'switching sessions commits the active table cell')
 wc.send('tool:external-session',{agent:'antigravity',id:'antigravity1'})
 await wait(text('.note-preview')+'?.includes("切换后保留")')
 await click('.note-tools button:last-child')
 await wait('!!document.querySelector(".cm-table-widget")')
 await click('[title="切换到 Markdown 源码"]')
 await wait(text('.note-editor .cm-content')+'?.includes("## 阶段决定")')
 await click('[title="切换到实时编辑"]')
 await wait('!!document.querySelector(".cm-heading--2")')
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
 await js("(()=>{const dt=new DataTransfer();dt.items.add(new File([Uint8Array.from(atob('"+png+"'),c=>c.charCodeAt(0))],'shot.png',{type:'image/png'}));document.querySelector('.note-editor .cm-content').dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}))})()")
 await wait('document.querySelector(".cm-note-image img")?.naturalWidth===1')
 await wait(text('.notebook footer')+'?.includes("已保存")')
 assert.match((await notes('get',noteSession)).body,/assets\/[a-f0-9]{64}\.png/)
 await click('.note-tools button:last-child')
 await wait('document.querySelector(".note-preview img")?.naturalWidth===1')
 const imageReads=assetReads
 const aligned=await js(`(()=>{
   const item=document.querySelector('.note-preview .note-task'),box=item.querySelector('input').getBoundingClientRect(),paragraph=item.querySelector('p')?.getBoundingClientRect()
   window.previewImage=document.querySelector('.note-preview img')
   return !!paragraph&&Math.abs(box.top-paragraph.top)<12&&paragraph.left>box.right
 })()`)
 assert.ok(aligned,'loose task paragraphs begin on the checkbox line')
 await click('.note-preview .note-task input')
 await delay(650)
 assert.ok(await js('window.previewImage===document.querySelector(".note-preview img")'),'unrelated updates preserve the image element')
 assert.equal(assetReads,imageReads,'checkbox and save updates do not reload the image')
 await click('.note-preview .note-task input')
 await click('.note-tools button:last-child')
 await write('快速切换会话')
 wc.send('tool:external-session',{agent:'claude',id:'claude3'})
 await wait(text('.session-reader-scroll')+'?.includes("claude Example")')
 await wait('!!document.querySelector(".note-empty")')
 assert.equal(await js('!!document.querySelector(".note-editor")'),false,'switching sessions opens note in preview')
 wc.send('tool:external-session',{agent:'antigravity',id:'antigravity1'})
 await wait(text('.note-preview')+'?.includes("快速切换会话")')
 assert.equal(await js('!!document.querySelector(".note-editor")'),false,'returning to a session opens saved note in preview')
 await js("(()=>{const x=document.querySelector('.session-search input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(x,'快速切换');x.dispatchEvent(new Event('input',{bubbles:true}))})()")
 await wait('document.querySelectorAll(".note-results button").length===1')
 await click('.note-results button')
 await wait(text('.note-preview')+'?.includes("快速切换会话")')
 await click('.note-tools button:last-child')
 await write('视觉编辑')
 await press('A',['control'])
 await delay(40)
 await press('B',['control'])
 await press('S',['control'])
 for(let i=0;i<70&&(await notes('get',noteSession)).body!=='**视觉编辑**';i++)await delay(50)
 assert.equal((await notes('get',noteSession)).body,'**视觉编辑**','formatting acts on the Markdown source')
 await press('Z',['control'])
 await press('S',['control'])
 for(let i=0;i<70&&(await notes('get',noteSession)).body!=='视觉编辑';i++)await delay(50)
 assert.equal((await notes('get',noteSession)).body,'视觉编辑','undo restores the unformatted text')
 const original='---\n# 保留注释和引号\nkey: "value"\n---\n\n正文'
 await write(original)
 await press('S',['control'])
 for(let i=0;i<70&&(await notes('get',noteSession)).body!==original;i++)await delay(50)
 assert.equal((await notes('get',noteSession)).body,original,'Markdown frontmatter stays byte-for-byte intact')
 await write('第一次保存')
 saveDelay=450
 await press('S',['control'])
 await write('写入期间的最新草稿')
 await press('S',['control'])
 for(let i=0;i<70&&(await notes('get',noteSession)).body!=='写入期间的最新草稿';i++)await delay(50)
 assert.equal((await notes('get',noteSession)).body,'写入期间的最新草稿','save again after an in-flight write')
 // The same persisted setting controls editor, preview and cross-session toggles.
 await write('- [ ] 甲\n- [ ] 乙\n- [x] 丙')
 await wait('document.querySelectorAll(".cm-task-checkbox").length===3')
 await click('.cm-task-checkbox[aria-label="完成 甲"]')
 for(let i=0;i<70&&(await notes('get',noteSession)).body!=='- [ ] 乙\n- [x] 甲\n- [x] 丙';i++)await delay(50)
 assert.equal((await notes('get',noteSession)).body,'- [ ] 乙\n- [x] 甲\n- [x] 丙','editor sorts a checked item')
 await js('document.querySelector(".note-editor .cm-content").focus()')
 await press('Z',['control']);await press('S',['control'])
 for(let i=0;i<70&&(await notes('get',noteSession)).body!=='- [ ] 甲\n- [ ] 乙\n- [x] 丙';i++)await delay(50)
 assert.equal((await notes('get',noteSession)).body,'- [ ] 甲\n- [ ] 乙\n- [x] 丙','editor undo reverses toggle and sort together')
 await click('.note-tools button:last-child')
 await wait('!!document.querySelector(".note-preview input[aria-label=甲]")')
 await click('.note-preview input[aria-label=甲]')
 for(let i=0;i<70&&(await notes('get',noteSession)).body!=='- [ ] 乙\n- [x] 甲\n- [x] 丙';i++)await delay(50)
 assert.equal((await notes('get',noteSession)).body,'- [ ] 乙\n- [x] 甲\n- [x] 丙','preview sorts a checked item')
 await click('[title="撤销最近一次排序"]')
 for(let i=0;i<70&&(await notes('get',noteSession)).body!=='- [x] 甲\n- [ ] 乙\n- [x] 丙';i++)await delay(50)
 assert.equal((await notes('get',noteSession)).body,'- [x] 甲\n- [ ] 乙\n- [x] 丙','preview undo keeps the completed status')
 await js('document.documentElement.style.setProperty("--split","215px")')
 await click('[aria-label="会话设置"]')
 await wait('!!document.querySelector("[aria-label=待办自动排序]:checked")')
 assert.ok(await js(`(()=>{const r=document.querySelector('.session-settings-panel').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth})()`),'settings stay visible in a narrow sidebar')
 await click('[aria-label="待办自动排序"]')
 assert.equal(autoSort,false)
 await click('[aria-label="会话设置"]')
 await click('.note-preview input[aria-label=丙]')
 for(let i=0;i<70&&(await notes('get',noteSession)).body!=='- [x] 甲\n- [ ] 乙\n- [ ] 丙';i++)await delay(50)
 assert.equal((await notes('get',noteSession)).body,'- [x] 甲\n- [ ] 乙\n- [ ] 丙','disabled setting keeps the order')
 await click('[aria-label="会话设置"]')
 await click('[aria-label="待办自动排序"]')
 assert.equal(autoSort,true)
 await click('[aria-label="会话设置"]')
 await js('document.documentElement.style.setProperty("--split","292px")')
 await js(`(()=>{const el=document.querySelector('.session-search input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'');el.dispatchEvent(new Event('input',{bubbles:true}))})()`)
 await click('.todo-toggle')
 await wait(`!!document.querySelector('.note-results input[aria-label="完成 乙"]')`)
 await click('.note-results input[aria-label="完成 乙"]')
 for(let i=0;i<70&&(await notes('get',noteSession)).body!=='- [ ] 丙\n- [x] 甲\n- [x] 乙';i++)await delay(50)
 assert.equal((await notes('get',noteSession)).body,'- [ ] 丙\n- [x] 甲\n- [x] 乙','cross-session toggle shares the setting')
 await click('.todo-toggle')
 await click('.note-tools button:last-child')
 await wait('!!document.querySelector(".note-editor .cm-content")')
 // Block overrides remain with Markdown and work in both editor and preview.
 await write('- [ ] 甲\n- [ ] 乙\n\n- [ ] 丙\n- [ ] 丁')
 await wait(`!!document.querySelector('.note-editor select[aria-label="待办块排序：甲"]')`)
 await js(`(()=>{const el=document.querySelector('.note-editor select[aria-label="待办块排序：甲"]');el.value='off';el.dispatchEvent(new Event('change',{bubbles:true}))})()`)
 await wait(`!!document.querySelector('.note-editor select[aria-label="待办块排序：丙"]')`)
 await js(`(()=>{const el=document.querySelector('.note-editor select[aria-label="待办块排序：丙"]');el.value='on';el.dispatchEvent(new Event('change',{bubbles:true}))})()`)
 await wait(text('.notebook footer')+'?.includes("已保存")')
 const overrides=(await notes('get',noteSession)).body
 assert.match(overrides,/<!-- harness-sessions:task-sort=off -->\n- \[ \] 甲/)
 assert.match(overrides,/<!-- harness-sessions:task-sort=on -->\n- \[ \] 丙/)
 await click('.cm-task-checkbox[aria-label="完成 甲"]')
 await wait(`document.querySelector('.cm-task-checkbox[aria-label="取消完成 甲"]')`)
 await wait(text('.notebook footer')+'?.includes("已保存")')
 assert.match((await notes('get',noteSession)).body,/\[x\] 甲\n- \[ \] 乙/,'block off overrides global on')
 await click('[aria-label="会话设置"]');await click('[aria-label="待办自动排序"]');await click('[aria-label="会话设置"]')
 await click('.cm-task-checkbox[aria-label="完成 丙"]')
 await wait(`document.querySelector('.cm-task-checkbox[aria-label="取消完成 丙"]')`)
 await wait(text('.notebook footer')+'?.includes("已保存")')
 assert.match((await notes('get',noteSession)).body,/\[ \] 丁\n- \[x\] 丙/,'block on overrides global off')
 await click('.note-tools button:last-child')
 await wait(`!!document.querySelector('.note-preview select[aria-label="待办块排序：甲"]')`)
 assert.equal(await js(`document.querySelector('.note-preview select[aria-label="待办块排序：甲"]').value`),'off')
 assert.equal(await js(`document.querySelector('.note-preview select[aria-label="待办块排序：丁"]').value`),'on')
 assert.equal(await js(`document.querySelector('.note-preview select[aria-label="待办块排序：甲"]').parentElement.textContent.includes('关闭')`),true,'block status is visible')
 await js(`document.querySelector('.note-preview input[aria-label="甲"]').dispatchEvent(new MouseEvent('mouseover',{bubbles:true}))`)
 assert.equal(await js(`document.querySelectorAll('.note-preview .note-block-hover').length`),2,'hover highlights only the active block')
 if(process.env.SESSION_PREVIEW)fs.writeFileSync(process.env.SESSION_PREVIEW.replace('.png','-blocks.png'),(await wc.capturePage()).toPNG())
 await js(`(()=>{const el=document.querySelector('.note-preview select[aria-label="待办块排序：甲"]');el.value='inherit';el.dispatchEvent(new Event('change',{bubbles:true}))})()`)
 await wait(text('.notebook footer')+'?.includes("已保存")')
 assert.doesNotMatch((await notes('get',noteSession)).body,/task-sort=off/,'preview can restore inherit')
 await click('[aria-label="会话设置"]');await click('[aria-label="待办自动排序"]');await click('[aria-label="会话设置"]')
 await js(`document.querySelector('.note-preview input[aria-label="甲"]').focus()`)
 await press('Enter',['control'])
 await wait('!!document.querySelector(".note-editor .cm-content")')
 await wait('document.activeElement?.classList.contains("cm-content")')
 await press('Enter',['control'])
 await wait('document.activeElement?.classList.contains("note-scroll")')
 await js(`document.querySelector('.session-search input').focus()`)
 await press('Enter',['control'])
 assert.ok(await js(`!!document.querySelector('.note-preview')&&document.activeElement.matches('.session-search input')`),'search keeps its keyboard behavior')
 await js(`document.querySelector('.note-scroll').focus()`)
 await press('Enter',['control'])
 await wait('document.activeElement?.classList.contains("cm-content")')
 await click('[title="收起右栏"]')
 await js(`document.querySelector('.session-reader-scroll').focus()`)
 await press('Enter',['control'])
 await wait('document.activeElement?.classList.contains("cm-content")')
 await js(`document.querySelector('.session-search input').focus()`)
 await press('F6')
 await wait('document.activeElement?.classList.contains("session-reader-scroll")')
 await press('F6')
 await wait(`document.activeElement?.matches('.notebook header [role="tab"][aria-selected="true"]')`)
 await press('F6')
 await wait(`document.activeElement?.matches('.session-search input')`)
 await press('F6',['shift'])
 await wait(`document.activeElement?.matches('.notebook header [role="tab"][aria-selected="true"]')`)
 await js(`document.querySelector('.note-editor .cm-content').focus()`)
 const previous=await notes('get',noteSession)
 await write('本窗口保留的草稿')
 await notes('save',noteSession,{revision:previous.revision,body:'另一个窗口的更新'})
 await press('S',['control'])
 await wait(text('.note-error')+'?.includes("其他窗口")')
 assert.ok(await js(text('.cm-content')+'?.includes("本窗口保留的草稿")'),'conflict keeps the local draft')
 assert.equal((await notes('get',noteSession)).body,'另一个窗口的更新')
 console.log('Session UI: passed')
 app.exit(0)
}).catch(e=>{console.error(e);app.exit(1)})
