const {app, BrowserWindow, ipcMain, nativeTheme}=require('electron')
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {setTimeout:delay}=require('node:timers/promises')
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'sessions-side-test-'))
app.setPath('userData',profile);app.disableHardwareAcceleration()
const root=path.resolve(__dirname,'../bundled/harness-sessions')
const notes=require(path.join(root,'electron/notebook.cjs')).notebook(profile,()=>{},()=>true)
const now=Date.now()
const sessions=[{id:'main',title:'主会话',projectId:'codex:demo',workspace:'C:/demo',updatedAt:now-2000},
  {id:'side',parentId:'main',title:'侧聊方案',projectId:'codex:demo',workspace:'C:/demo',updatedAt:now}]
const project={id:'codex:demo',name:'示例项目',roots:['C:/demo']}
const provider={id:'codex',name:'Codex',status:'ready',version:'test',cursor:null,projects:[project],sessions}
const cp={id:'claude:demo',name:'Claude 项目',roots:['C:/claude']}
const claude={id:'claude',name:'Claude Code',status:'ready',version:'test',cursor:null,projects:[cp],sessions:[
 {id:'cmain',title:'Claude 主会话',projectId:cp.id,workspace:'C:/claude',updatedAt:now-40000},
 {id:'cchild',parentId:'cmain',relationKind:'child',title:'Claude 子任务',projectId:cp.id,workspace:'C:/claude',updatedAt:now-30000},
 {id:'cside',parentId:'cmain',relationKind:'side',title:'Claude 侧聊',projectId:cp.id,workspace:'C:/claude',updatedAt:now-20000}
]}
ipcMain.handle('plugin',(_,method,agent,id,cursor)=>{
 if(method==='harness-list')return {projects:[project,cp],providers:[provider,claude]}
 if(method==='harness-recent')return null
 if(method==='harness-read')return {messages:[{role:'user',blocks:[{text:'独立对话'}]}],cursor:null}
 if(method==='harness-inspect')return {live:'unknown'}
 if(method==='notebook')return notes(agent,id,cursor)
 if(method==='mode'||method==='note-auto-sort')return true
 if(method==='list-view')return agent||'projects'
 return null
})
app.whenReady().then(async()=>{
 nativeTheme.themeSource='dark'
 const win=new BrowserWindow({width:980,height:740,show:false,webPreferences:{offscreen:true,preload:path.resolve(__dirname,'../runtime/plugin-preload.cjs'),backgroundThrottling:false,additionalArguments:['--desk-split=292']}})
 await win.loadFile(path.join(root,'dist/index.html'))
 const js=s=>win.webContents.executeJavaScript(s).catch(e=>{console.error('UI expression:',s);throw e})
 for(let i=0;i<100&&!await js('!!document.querySelector(".session-tree-toggle")');i++)await delay(50)
 assert.equal(await js('document.querySelector(".session-children .session-row strong")?.textContent'),'侧聊方案')
 await js('document.querySelector(".session-tree-toggle").click()')
 assert.equal(await js('[...document.querySelectorAll(".session-children .session-row")].filter(row=>row.textContent.includes("侧聊方案")).length'),0)
 await js('document.querySelector(".session-tree-toggle").click()')
 await js('document.querySelector(".session-children .session-row").click()')
 for(let i=0;i<50&&!await js('!!document.querySelector(".session-children .session-row[aria-current=true]")');i++)await delay(30)
 assert.equal(await js('document.querySelector(".session-children .session-row[aria-current=true] strong")?.textContent'),'侧聊方案')
 await js('document.querySelector(".session-views button:nth-child(2)").click()')
 assert.equal(await js('document.querySelector(".session-recent .session-children .session-row strong")?.textContent'),'侧聊方案')
 const parent={provider:'codex',id:'main'},child={provider:'codex',id:'side'}
 for(const [session,body] of [[parent,'主会话笔记'],[child,'侧聊笔记']]){
   const previous=await notes('get',session)
   await notes('save',session,{revision:previous.revision,body})
 }
 assert.equal((await notes('get',parent)).body,'主会话笔记')
 assert.equal((await notes('get',child)).body,'侧聊笔记')
 const search=term=>js(`(()=>{const e=document.querySelector('[aria-label="搜索项目和会话"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(term)});e.dispatchEvent(new Event('input',{bubbles:true}))})()`)
 await search('完全不匹配')
 for(let i=0;i<70&&await js('!!document.querySelector(".session-recent .session-row")');i++)await delay(50)
 assert.equal(await js('document.querySelectorAll(".session-recent .session-row").length'),0)
 await search('侧聊方案')
 for(let i=0;i<70&&!await js('!!document.querySelector(".session-recent .session-children .session-row")');i++)await delay(50)
 assert.equal(await js('document.querySelector(".session-recent .session-tree-line strong")?.textContent'),'主会话')
 assert.equal(await js('document.querySelector(".session-recent .session-children .session-row strong")?.textContent'),'侧聊方案')
 await js('document.querySelectorAll(".harness-provider")[2].click()')
 for(let i=0;i<70&&!await js('document.querySelector(".session-recent .session-children .session-row strong")?.textContent==="Claude 侧聊"');i++)await delay(50)
 const labels=await js('Array.from(document.querySelectorAll(".session-children .session-row"),e=>[e.querySelector("strong").textContent,e.querySelector(".session-side-label")?.textContent])')
 assert.deepEqual(labels,[['Claude 侧聊','侧聊'],['Claude 子任务','子会话']])
 await js('document.documentElement.style.setProperty("--split","215px")')
 assert.equal(await js('Array.from(document.querySelectorAll(".session-side-label"),e=>getComputedStyle(e).display!=="none").every(Boolean)'),true)
 if(process.env.SESSION_SIDE_PREVIEW)fs.writeFileSync(process.env.SESSION_SIDE_PREVIEW,(await win.webContents.capturePage()).toPNG())
 console.log('Side chat hierarchy, selection, expansion and view switching passed')
 win.destroy();app.exit(0)
}).catch(error=>{console.error(error);app.exit(1)})
