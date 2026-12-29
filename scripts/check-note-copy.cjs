const {app,BrowserWindow,ipcMain,nativeTheme}=require('electron')
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {setTimeout:delay}=require('node:timers/promises')
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'sessions-copy-ui-'))
app.setPath('userData',profile);app.disableHardwareAcceleration()
const root=path.resolve(__dirname,'../bundled/harness-sessions')
const title='研发任务的完整长标题用于检查侧聊缩进与很长很长的中文内容是否会在左侧栏完整换行'
const childTitle='子会话标题非常非常长ABCDEFGHIJKLMN0123456789需要完整显示且不遮挡状态和时间'
const project={id:'codex:demo',name:'一个非常非常长的项目名称需要在窄侧栏中完整显示',roots:['C:/demo']}
const session={id:'main',title,projectId:project.id,workspace:'C:/demo',updatedAt:Date.now()}
const child={id:'side',parentId:'main',title:childTitle,projectId:project.id,workspace:'C:/demo',updatedAt:Date.now()-1000}
const provider={id:'codex',name:'Codex',status:'ready',version:'test',cursor:null,projects:[project],sessions:[session,child]}
const initial='- [ ] 父任务 **完整内容**\n\n  附加说明\n\n  - [ ] 子任务甲\n  - [x] 子任务乙\n\n- [x] 同级任务\n\n## 单项\n\n- [ ] 单独任务\n'
const expected='父任务 **完整内容**\n\n  附加说明\n\n  - [ ] 子任务甲\n  - [x] 子任务乙'
const handlers={},copies=[]
let rejectCopy=false
function emit(name,value){for(const win of BrowserWindow.getAllWindows())win.webContents.send('tool:'+name,value)}
ipcMain.handle('plugin',(_,method,...args)=>{
  if(method==='harness-list')return {projects:[project],providers:[provider]}
  if(method==='harness-recent')return null
  if(method==='harness-read')return {messages:[],cursor:null}
  if(method==='harness-inspect')return {live:'unknown'}
  if(method==='list-view')return args[0]||'projects'
  if(method==='mode')return true
  if(method==='note-copy')return handlers[method]((action,text)=>{assert.equal(action,'copy');if(rejectCopy)throw Error('clipboard unavailable');copies.push(text)},...args)
  if(method==='notebook'||method==='note-auto-sort'||method==='session-content-default')return handlers[method](null,...args)
  return null
})
app.whenReady().then(async()=>{
  await require(path.join(root,'electron/backend.cjs')).start({dir:profile,handle:(key,fn)=>handlers[key]=fn,emit})
  const note={provider:'codex',id:'main',title,workspace:'C:/demo'}
  const blank=await handlers.notebook(null,'get',note)
  await handlers.notebook(null,'save',note,{revision:blank.revision,body:initial})
  nativeTheme.themeSource='dark'
  const win=new BrowserWindow({width:1440,height:820,show:false,webPreferences:{offscreen:true,backgroundThrottling:false,
    preload:path.resolve(__dirname,'../runtime/plugin-preload.cjs'),additionalArguments:['--desk-split=360']}})
  const wc=win.webContents,js=code=>wc.executeJavaScript(code).catch(e=>{console.error('UI expression:',code);throw e})
  const wait=async code=>{for(let i=0;i<120;i++){if(await js(code))return;await delay(50)}throw Error('Timed out: '+code)}
  const click=async selector=>{await wait('!!document.querySelector('+JSON.stringify(selector)+')');await js('document.querySelector('+JSON.stringify(selector)+').click()');await delay(80)}
  const grip=(zone,label)=>`${zone} .note-task-grip[aria-label*="${label}"]`
  const pos=selector=>js(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()`)
  const mouse=async(selector,ms=850)=>{
    const point=await pos(selector)
    wc.sendInputEvent({type:'mouseMove',...point})
    wc.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point})
    await delay(ms)
    return ()=>wc.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point})
  }
  const synthetic=(selector,type,extra={})=>js(`(()=>{const h=document.querySelector(${JSON.stringify(selector)}),r=h.getBoundingClientRect();h.dispatchEvent(new PointerEvent(${JSON.stringify(type)},{bubbles:true,cancelable:true,pointerId:71,isPrimary:true,pointerType:'touch',button:0,clientX:r.left+5,clientY:r.top+5,...${JSON.stringify(extra)}}))})()`)
  await win.loadFile(path.join(root,'dist/index.html'))
  await wait(`document.querySelectorAll('.session-row').length===2`)
  assert.equal(await js(`getComputedStyle(document.documentElement).getPropertyValue('--split').trim()`),'360px')
  for(const width of [215,292,360,450]){
    await js(`document.documentElement.style.setProperty('--split','${width}px')`)
    const layout=await js(`(()=>{
      const parent=[...document.querySelectorAll('.session-row')].find(e=>e.textContent.includes(${JSON.stringify(title)}))
      const child=[...document.querySelectorAll('.session-row')].find(e=>e.textContent.includes(${JSON.stringify(childTitle)}))
      const els=[parent.querySelector('strong'),child.querySelector('strong'),document.querySelector('.session-project strong')]
      return els.map(e=>({text:e.textContent,whiteSpace:getComputedStyle(e).whiteSpace,ellipsis:getComputedStyle(e).textOverflow,overflow:getComputedStyle(e).overflow,clipped:e.scrollWidth>e.clientWidth+1}))
    })()`)
    assert.equal(layout[0].text,title);assert.equal(layout[1].text,childTitle)
    assert(layout.every(x=>x.whiteSpace==='nowrap'&&x.ellipsis==='ellipsis'&&x.overflow==='hidden'),'long titles stay single-line at '+width+'px: '+JSON.stringify(layout))
    assert(layout[0].clipped&&layout[1].clipped,'long titles are shortened when they do not fit at '+width+'px')
    assert.ok(await js(`(()=>{const e=document.querySelector('.session-list-scroll');return e.scrollWidth<=e.clientWidth+1})()`),'sidebar has no horizontal overflow at '+width+'px')
  }
  await js(`localStorage.setItem('desk.sidebar','292')`);await wc.reload()
  await wait(`document.querySelectorAll('.session-row').length===2`)
  assert.equal(await js(`getComputedStyle(document.documentElement).getPropertyValue('--split').trim()`),'292px','an existing sidebar width is preserved')
  await js(`document.documentElement.style.setProperty('--split','360px')`)
  await click('.session-row')
  await wait(`!!document.querySelector('.session-reader')`)
  if(await js(`document.querySelector('.notebook').hidden`))await click('[title="笔记与详情"]')
  await wait(`!!document.querySelector(${JSON.stringify(grip('.note-editor','父任务'))})`)
  if(process.env.SESSION_TASK_PREVIEW)fs.writeFileSync(process.env.SESSION_TASK_PREVIEW,(await wc.capturePage()).toPNG())
  const parent=grip('.note-editor','父任务'),single=grip('.note-editor','单独任务')
  assert.equal(await js(`document.querySelector(${JSON.stringify(single)}).draggable`),false,'a single task offers copy without suggesting a drag')
  let release=await mouse(parent)
  assert.deepEqual(copies,[expected],'long hold copies the entire parent task before release')
  await wait(`document.querySelector('.note-copy-feedback')?.textContent==='已复制待办'`)
  if(process.env.SESSION_TASK_PREVIEW)fs.writeFileSync(process.env.SESSION_TASK_PREVIEW.replace('.png','-copied.png'),(await wc.capturePage()).toPNG())
  release();await delay(120)
  assert.equal(copies.length,1,'release does not copy again')
  await synthetic(parent,'pointerdown')
  const menuPrevented=await js(`(()=>{const e=new MouseEvent('contextmenu',{bubbles:true,cancelable:true});document.querySelector(${JSON.stringify(parent)}).dispatchEvent(e);return e.defaultPrevented})()`)
  assert.equal(menuPrevented,true,'a touch context menu cannot interrupt a long press')
  await delay(850)
  assert.deepEqual(copies,[expected,expected],'a touch hold copies the same task')
  await synthetic(parent,'pointerup')
  const copied=copies.length
  release=await mouse(parent,160);release();await delay(750)
  assert.equal(copies.length,copied,'short clicks do not copy')
  await synthetic(parent,'pointerdown')
  await synthetic(parent,'pointermove',{clientX:900,clientY:400})
  await delay(800)
  assert.equal(copies.length,copied,'moving cancels a touch hold')
  await synthetic(parent,'pointerup')
  await synthetic(parent,'pointerdown');await synthetic(parent,'pointercancel');await delay(800)
  assert.equal(copies.length,copied,'pointer cancellation cannot copy')
  await synthetic(parent,'pointerdown');await synthetic(parent,'pointerout');await delay(800)
  assert.equal(copies.length,copied,'leaving the window cancels a hold')
  await synthetic(parent,'pointerdown')
  await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`)
  await delay(800)
  assert.equal(copies.length,copied,'Escape cancels a hold')
  // Keep the edit in the same browser turn as the start of the hold, even
  // when the runner is busy and renderer IPC takes longer than the timer.
  await js(`(()=>{
    const handle=document.querySelector(${JSON.stringify(parent)})
    handle.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,cancelable:true,pointerId:71,isPrimary:true,pointerType:'touch',button:0}))
    document.querySelector('.cm-task-checkbox[aria-label$=" 子任务甲"]').click()
  })()`)
  await wait(`!!document.querySelector('.cm-task-checkbox[aria-label="取消完成 子任务甲"]')`)
  await delay(800)
  assert.equal(copies.length,copied,'a note changed during the hold is not copied')
  await click('.cm-task-checkbox[aria-label$=" 子任务甲"]')
  await wait(`!!document.querySelector(${JSON.stringify(parent)})`)
  await synthetic(parent,'pointerdown')
  await js(`(()=>{const h=document.querySelector(${JSON.stringify(parent)}),d=new DataTransfer(),r=h.getBoundingClientRect();window.taskDrag=d;h.dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:d,clientX:r.left+3,clientY:r.top+3}))})()`)
  await delay(800)
  assert.equal(copies.length,copied,'starting a drag cancels copying')
  assert.deepEqual(await js(`Array.from(window.taskDrag.types)`),['application/x-harness-note-task'],'drag payload does not expose note text')
  await js(`(()=>{const h=document.querySelector(${JSON.stringify(grip('.note-editor','同级任务'))}),row=h.closest('.cm-line'),r=row.getBoundingClientRect();row.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:window.taskDrag,clientX:r.left+8,clientY:r.bottom-2}));row.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:window.taskDrag,clientX:r.left+8,clientY:r.bottom-2}))})()`)
  for(let i=0;i<100&&(await handlers.notebook(null,'get',note)).body.indexOf('[x] 同级任务')>(await handlers.notebook(null,'get',note)).body.indexOf('[ ] 父任务');i++)await delay(50)
  const reordered=(await handlers.notebook(null,'get',note)).body
  assert(reordered.indexOf('[x] 同级任务')<reordered.indexOf('[ ] 父任务'),'drag sorting still moves the whole task')
  await js(`document.querySelector(${JSON.stringify(parent)}).focus()`)
  wc.sendInputEvent({type:'keyDown',keyCode:'Up'});wc.sendInputEvent({type:'keyUp',keyCode:'Up'})
  for(let i=0;i<100&&(await handlers.notebook(null,'get',note)).body.indexOf('[ ] 父任务')>(await handlers.notebook(null,'get',note)).body.indexOf('[x] 同级任务');i++)await delay(50)
  assert((await handlers.notebook(null,'get',note)).body.indexOf('[ ] 父任务')<(await handlers.notebook(null,'get',note)).body.indexOf('[x] 同级任务'),'keyboard sorting still works')
  await wait(`!!document.querySelector(${JSON.stringify(single)})`)
  await js(`document.querySelector(${JSON.stringify(single)}).focus()`)
  wc.sendInputEvent({type:'keyDown',keyCode:'Enter'});wc.sendInputEvent({type:'keyUp',keyCode:'Enter'})
  for(let i=0;i<50&&copies.length<copied+1;i++)await delay(40)
  assert.equal(copies[copied],'单独任务','keyboard copy works for a single task')
  rejectCopy=true
  await js(`document.querySelector(${JSON.stringify(single)}).focus()`)
  wc.sendInputEvent({type:'keyDown',keyCode:'Enter'});wc.sendInputEvent({type:'keyUp',keyCode:'Enter'})
  await wait(`document.querySelector('.note-copy-feedback[data-failed=true]')?.textContent.includes('复制失败')`)
  assert.equal(copies.length,copied+1,'clipboard failure is reported and not treated as success')
  rejectCopy=false
  await click('.note-tools button:last-child')
  await wait(`!!document.querySelector(${JSON.stringify(grip('.note-editor','父任务'))})`)
  release=await mouse(grip('.note-editor','父任务'))
  assert.equal(copies.length,copied+1,'read mode does not expose a writable task grip')
  release()
  await click('.note-tools button:last-child')
  await wait(`!!document.querySelector('.note-editor[data-readonly="false"]')`)
  release=await mouse(grip('.note-editor','父任务'))
  assert.equal(copies[copied+1],expected,'leaving read mode restores long hold without changing the note')
  release()
  await wait(`!document.querySelector('.note-task-grip:active')`)
  console.log('Task long press, copy safety, keyboard, drag sorting and single-line sidebar passed')
  win.destroy();app.exit(0)
}).catch(error=>{console.error(error);app.exit(1)})
