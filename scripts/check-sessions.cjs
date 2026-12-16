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
  updatedAt:Date.now()-i*360000-agentNames.indexOf(id)*60000,id:id+i,projectId:i<5?'demo':'other',workspace:i<5?'C:\\demo':'C:\\worktrees\\repo'
}))})
const catalog={projects:[{id:'demo',name:'demo',roots:['C:\\demo']},{id:'other',name:'repo',roots:['C:\\repo']}],providers:agentNames.map((id,i)=>source(id,[35,9,8][i]))}
ipcMain.handle('plugin',(_,method,agent)=> {
 if(method==='harness-list')return catalog
 if(method==='list-view')return agent||'projects'
 if(method==='mode')return true
 if(method==='harness-read')return {messages:[{role:'assistant',blocks:[{text:agent+' Example'}]}],cursor:null}
 if(method==='harness-inspect')return {live:'unknown'}
 return null
})
app.whenReady().then(async()=>{
 nativeTheme.themeSource='dark'
 const win=new BrowserWindow({width:980,height:740,show:false,webPreferences:{offscreen:true,preload:path.resolve(__dirname,'../runtime/plugin-preload.cjs'),backgroundThrottling:false,additionalArguments:['--desk-split=292']}})
 const wc=win.webContents, js=script=>wc.executeJavaScript(script)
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

 await click('.session-scope button:last-child')
 assert.ok(await js(text('.session-list-footer')+'?.includes("30 条")'))
 await click('.session-expand')
 assert.equal(await js('document.querySelectorAll(".session-group .session-row").length'),30)
 await click('.session-scope button')
 await click('[aria-label="Antigravity"]')
 await click('.session-views button:last-child')
 assert.equal(await js('document.querySelectorAll(".session-recent button").length'),8)
 assert.equal(await js('document.querySelectorAll(".session-project").length'),0)
 wc.send('tool:project',{fromTray:true,agent:'antigravity',id:'antigravity0'})
 await wait('document.querySelector(".session-recent [aria-current=true]") !== null')
 await click('.session-recent button')
 await wait(text('.session-reader-scroll')+'?.includes("antigravity Example")')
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
 console.log('Session UI: passed')
 app.exit(0)
}).catch(e=>{console.error(e);app.exit(1)})
