const {app,BrowserWindow,ipcMain,nativeTheme}=require('electron')
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {setTimeout:delay}=require('node:timers/promises')
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'sessions-overview-ui-'))
app.setPath('userData',profile);app.disableHardwareAcceleration();app.on('window-all-closed',()=>{})
const root=path.resolve(__dirname,'../bundled/harness-sessions')
const {summarizeProviders}=require(path.join(root,'electron/session-overview.cjs'))
const notes=require(path.join(root,'electron/notebook.cjs')).notebook(profile,(name,value)=>{
  for(const win of BrowserWindow.getAllWindows())win.webContents.send('tool:'+name,value)
})
const now=Date.now(),project={id:'demo',name:'测试项目',roots:['C:/demo']}
const make=(provider,id,title,stamp)=>({provider,id,title,workspace:'C:/demo',projectId:provider+':demo',updatedAt:now-stamp})
const first=make('codex','c1','开发功能',1000),waiting=make('codex','c2','等待确认',2000),unknown=make('codex','c3','历史会话',3000)
const claude=make('claude','a1','修复问题',1500),other=make('claude','a2','另一个会话',3000)
const agy=make('antigravity','g1','设计界面',1000),agy2=make('antigravity','g2','整理文档',4000)
const providers=[
  {id:'codex',name:'Codex',status:'ready',version:'1.0',cursor:null,sessions:[first,waiting,unknown]},
  {id:'claude',name:'Claude Code',status:'ready',version:'2.0',cursor:null,sessions:[claude,other]},
  {id:'antigravity',name:'Antigravity',status:'ready',cursor:null,sessions:[agy,agy2]}
].map(p=>({...p,projects:[{...project,id:p.id+':demo'}]}))
const codexEvents=new Map([['c1',{live:'working',at:now}],['c2',{live:'waiting',at:now}]])
let failed=false,calls=0
ipcMain.handle('plugin',(_,method,...args)=>{
  if(method==='notebook')return notes(...args)
  if(method==='harness-list')return {projects:providers.flatMap(p=>p.projects),providers}
  if(method==='harness-overview'){
    calls++
    if(failed)throw Error('测试刷新失败')
    return {checkedAt:Date.now(),providers:summarizeProviders(providers,{codexEvents,claudeAgents:[{id:'a1',live:'working'}]},now)}
  }
  if(method==='locate')return providers.find(p=>p.id===args[0])?.sessions.find(s=>s.id===args[1])
  if(method==='harness-read')return {messages:[{role:'user',blocks:[{text:'隔离会话内容'}]}],cursor:null}
  if(method==='harness-inspect')return {live:'unknown'}
  if(method==='harness-recent')return null
  if(method==='mode'||method==='note-auto-sort'||method==='session-content-default')return true
  if(method==='list-view')return args[0]||'projects'
  return null
})
app.whenReady().then(async()=>{
  const blank=await notes('get',first)
  const saved=await notes('save',first,{revision:blank.revision,body:'- [ ] 任务一\n- [ ] 任务二\n- [x] 已完成'})
  await notes('link',first,{other:claude,revision:saved.revision,noteId:saved.noteId})
  const empty=await notes('get',agy)
  await notes('save',agy,{revision:empty.revision,body:'- [ ] 另一项'})
  nativeTheme.themeSource='dark'
  const win=new BrowserWindow({width:1300,height:850,show:false,webPreferences:{offscreen:true,preload:path.resolve(__dirname,'../runtime/plugin-preload.cjs'),backgroundThrottling:false,additionalArguments:['--desk-split=360']}})
  await win.loadFile(path.join(root,'dist/index.html'))
  const wc=win.webContents,js=code=>wc.executeJavaScript(code)
  const wait=async code=>{for(let i=0;i<160;i++){if(await js(code))return;await delay(50)}throw Error('Timeout: '+code)}
  const click=async selector=>{await wait('!!document.querySelector('+JSON.stringify(selector)+')');await js('document.querySelector('+JSON.stringify(selector)+').click()')}
  await wait("document.querySelectorAll('.session-row').length>0")
  await js("Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});true")
  await click('[aria-label="统计视图"]')
  await wait("document.querySelector('[data-overview-total=working]')?.textContent==='2'")
  await js("delete document.hidden")
  assert.equal(await js("document.querySelector('[data-overview-total=waiting]').textContent"),'1')
  assert.equal(await js("document.querySelector('[data-overview-total=total]').textContent"),'7')
  await wait("document.querySelector('[data-overview-total=todo]')?.textContent==='3'")
  const shared=await notes('get',first)
  await notes('toggle',first,{revision:shared.revision,noteId:shared.noteId,pos:shared.items[0].pos})
  await wait("document.querySelector('[data-overview-total=todo]')?.textContent==='2'")
  const changed=await notes('get',first)
  await notes('toggle',first,{revision:changed.revision,noteId:changed.noteId,pos:changed.items.find(item=>item.label==='任务一').pos})
  await wait("document.querySelector('[data-overview-total=todo]')?.textContent==='3'")
  assert.equal(await js("document.querySelector('[data-overview-provider=antigravity] [data-overview-count=working]').textContent"),'—')
  assert(await js("document.querySelector('[data-overview-provider=antigravity]').textContent.includes('运行状态暂不可确认')"))
  assert(!await js("document.querySelector('[data-overview-provider=antigravity] .overview-bar').getAttribute('aria-label').includes('处理中 0')"))
  assert.equal(await js("document.querySelectorAll('.overview-active button').length"),3)
  if(process.env.SESSION_OVERVIEW_PREVIEW)fs.writeFileSync(process.env.SESSION_OVERVIEW_PREVIEW,(await wc.capturePage()).toPNG())
  await click('[data-overview-provider=codex] .overview-active button:first-of-type')
  await wait("document.querySelector('.session-reader h2')?.textContent==='等待确认'")
  assert.equal(await js("!!document.querySelector('.overview')"),false)
  await click('[aria-label="Claude Code"]')
  await click('[aria-label="统计视图"]')
  await wait("document.querySelector('[data-overview-total=total]')?.textContent==='7'")
  assert.equal(await js("document.querySelector('[data-overview-total=todo]').textContent"),'3','overview is global despite sidebar filters')
  await wait("!document.querySelector('[aria-label=\"刷新统计\"]').disabled")
  failed=true;await click('[aria-label="刷新统计"]')
  await wait("document.querySelector('.overview-warning')?.textContent.includes('测试刷新失败')")
  assert.equal(await js("document.querySelector('[data-overview-total=working]').textContent"),'2','failed refresh keeps the last successful snapshot')
  failed=false;codexEvents.set('c1',{live:'done',at:now})
  await click('[aria-label="刷新统计"]')
  await wait("document.querySelector('[data-overview-total=working]')?.textContent==='1'")
  assert(calls>=3)
  providers[0].status='error';providers[1].status='unavailable'
  await click('[aria-label="刷新统计"]')
  await wait("document.querySelector('[data-overview-total=working]')?.textContent==='—'")
  assert.equal(await js("document.querySelector('[data-overview-total=total]').textContent"),'2','unavailable providers are not counted as zero')
  providers[0].status='ready';providers[1].status='ready'
  await click('[aria-label="刷新统计"]')
  await wait("document.querySelector('[data-overview-total=total]')?.textContent==='7'")
  win.setSize(700,650)
  await delay(100)
  assert(await js("['.overview','.overview-metrics','.overview-providers','.session-views'].every(s=>{const e=document.querySelector(s);return e.scrollWidth<=e.clientWidth+1})"),'narrow layout has no horizontal overflow')
  nativeTheme.themeSource='light'
  await delay(100)
  if(process.env.SESSION_OVERVIEW_PREVIEW)fs.writeFileSync(process.env.SESSION_OVERVIEW_PREVIEW.replace('.png','-narrow.png'),(await wc.capturePage()).toPNG())
  win.destroy()
  console.log('Statistics view: counts, shared-note deduplication, filters, navigation, refresh failure and narrow layout passed')
  app.exit(0)
}).catch(error=>{console.error(error);app.exit(1)})
