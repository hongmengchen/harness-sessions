const {app,BrowserWindow,ipcMain,nativeTheme,ClipboardItem,nativeImage,clipboard}=require('electron')
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {setTimeout:delay}=require('node:timers/promises')
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'sessions-image-copy-'))
app.setPath('userData',profile);app.disableHardwareAcceleration()
const root=path.resolve(__dirname,'../bundled/harness-sessions')
const project={id:'codex:demo',name:'fixture',roots:['C:/fixture']}
const first={id:'first',title:'图片测试',projectId:project.id,workspace:'C:/fixture',updatedAt:Date.now()}
const second={id:'second',title:'另一会话',projectId:project.id,workspace:'C:/fixture',updatedAt:Date.now()-1000}
const provider={id:'codex',name:'Codex',status:'ready',version:'test',cursor:null,projects:[project],sessions:[first,second]}
const handlers={},copies=[],requests=[]
const hosted=process.env.GITHUB_ACTIONS==='true'&&process.env.RUNNER_ENVIRONMENT==='github-hosted'&&process.env.CI==='true'
let rejectCopy=false
function emit(name,value){for(const win of BrowserWindow.getAllWindows())win.webContents.send('tool:'+name,value)}
ipcMain.handle('plugin',(_,method,...args)=>{
  if(method==='harness-list')return {projects:[project],providers:[provider]}
  if(method==='harness-recent')return null
  if(method==='harness-read')return {messages:[],cursor:null}
  if(method==='harness-inspect')return {live:'unknown'}
  if(method==='list-view')return args[0]||'projects'
  if(method==='mode')return true
  if(method==='note-copy-image')return handlers[method](async(action,value)=>{
    assert.equal(action,'copy-image')
    if(rejectCopy)throw Error('clipboard unavailable')
    const target={write:async items=>{
      const blob=await items[0].getType('image/png')
      const bytes=Buffer.from(await blob.arrayBuffer())
      if(hosted){
        await clipboard.write(items)
        const read=await clipboard.read(),entry=read.find(item=>item.types.includes('image/png'))
        assert.ok(entry,'hosted runner clipboard must contain a PNG image')
        const actual=Buffer.from(await (await entry.getType('image/png')).arrayBuffer())
        const decoded=nativeImage.createFromBuffer(actual)
        assert.equal(decoded.isEmpty(),false)
        assert.deepEqual(decoded.getSize(),{width:3,height:2})
      }
      copies.push(bytes)
    }}
    await require('../runtime/image-clipboard.cjs').copyImage(value,{clipboard:target,ClipboardItem,nativeImage})
  },...args)
  if(method==='notebook'||method==='note-auto-sort'||method==='session-content-default'||method==='note-pin')return handlers[method](null,...args)
  return null
})
app.whenReady().then(async()=>{
  await require(path.join(root,'electron/backend.cjs')).start({dir:profile,handle:(name,fn)=>handlers[name]=fn,emit})
  const win=new BrowserWindow({width:1100,height:800,show:false,webPreferences:{offscreen:true,backgroundThrottling:false,
    sandbox:true,contextIsolation:true,nodeIntegration:false,preload:path.resolve(__dirname,'../runtime/plugin-preload.cjs'),additionalArguments:['--desk-split=360']}})
  const wc=win.webContents,js=code=>wc.executeJavaScript(code)
  wc.session.setPermissionRequestHandler((_wc,permission,done)=>{requests.push(permission);done(false)})
  await win.loadURL('data:text/html,<html><body>isolated image fixture</body></html>')
  const files=await js(`(()=>['png','jpeg','webp'].map((format,index)=>{const c=document.createElement('canvas');c.width=3;c.height=2;const x=c.getContext('2d');x.fillStyle=['red','green','blue'][index];x.fillRect(0,0,3,2);const u=c.toDataURL('image/'+format);if(!u.startsWith('data:image/'+format+';base64,'))throw Error('unsupported fixture');return {ext:format,base64:u.split(',')[1]}}))()`)
  const session={provider:'codex',id:first.id,title:first.title,workspace:first.workspace}
  const blank=await handlers.notebook(null,'get',session),sources=[]
  for(const file of files)sources.push(await handlers.notebook(null,'image',session,file))
  const body=sources.map((src,index)=>'!['+files[index].ext+']('+src+')').join('\n\n')
  await handlers.notebook(null,'save',session,{revision:blank.revision,body})
  nativeTheme.themeSource='dark'
  await win.loadFile(path.join(root,'dist/index.html'))
  const wait=async code=>{for(let i=0;i<120;i++){if(await js(code))return;await delay(50)}throw Error('Timed out: '+code)}
  const noteOpen=async stage=>assert.equal(await js("document.querySelector('#note-tab-note').getAttribute('aria-selected')"),'true',stage)
  const click=async selector=>{await wait('!!document.querySelector('+JSON.stringify(selector)+')');await js('document.querySelector('+JSON.stringify(selector)+').click()')}
  const menu=async(selector,index)=>{
    await wait(`document.querySelectorAll(${JSON.stringify(selector)}).length===3 && [...document.querySelectorAll(${JSON.stringify(selector)})].every(x=>x.naturalWidth===3 && x.getClientRects().length>0)`)
    const prevented=await js(`(()=>{const image=document.querySelectorAll(${JSON.stringify(selector)})[${index}];return !image.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:innerWidth-1,clientY:innerHeight-1}))})()`)
    assert.equal(prevented,true)
    await wait("!!document.querySelector('.note-image-menu [role=menuitem]')")
    assert.equal(await js(`(()=>{const r=document.querySelector('.note-image-menu').getBoundingClientRect();return r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight})()`),true)
  }
  const copy=async expected=>{
    await click('.note-image-menu button:last-of-type')
    for(let i=0;i<100&&copies.length<expected;i++)await delay(40)
    assert.equal(copies.length,expected)
    await wait("document.querySelector('.note-image-menu button:last-of-type')?.textContent.includes('已复制')")
    const image=nativeImage.createFromBuffer(copies.at(-1))
    assert.equal(image.isEmpty(),false)
    assert.deepEqual(image.getSize(),{width:3,height:2})
    await wait("!document.querySelector('.note-image-menu')")
  }
  await wait("document.querySelectorAll('.session-row').length===2")
  await click('.session-row')
  await wait("!!document.querySelector('#note-tab-note')")
  if(await js("document.querySelector('#note-tab-note').getAttribute('aria-selected')")!=='true')await click('.session-reader [title="笔记与详情"]')
  await noteOpen('the note must be visible before testing image actions')
  await menu('.note-editor img[data-note-image]',0)
  await click('.note-image-menu button:first-of-type')
  await wait("!!document.querySelector('.note-image-modal img')")
  await click('.note-image-modal-close')
  assert.equal(copies.length,0,'preview does not copy the image')
  for(let index=0;index<files.length;index++){
    await menu('.note-editor img[data-note-image]',index)
    await copy(index+1)
  }
  assert.equal(copies[0].toString('base64'),files[0].base64,'PNG bytes are preserved')
  assert.notEqual(copies[1].toString('base64'),files[1].base64,'JPEG is converted to PNG')
  assert.notEqual(copies[2].toString('base64'),files[2].base64,'WebP is converted to PNG')
  await menu('.note-editor img[data-note-image]',0)
  rejectCopy=true;await click('.note-image-menu button:last-of-type')
  await wait("document.querySelector('.note-image-menu [role=alert]')?.textContent.includes('复制失败')")
  assert.equal(copies.length,3)
  rejectCopy=false;await copy(4)
  await noteOpen('note remains open after image copy')
  await menu('.note-editor img[data-note-image]',0)
  await noteOpen('note remains open before dismissing image menu')
  await js("document.querySelector('.note-image-menu button:last-of-type').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))")
  await wait("!document.querySelector('.note-image-menu')")
  await noteOpen('Escape dismisses only the image menu')
  await menu('.note-editor img[data-note-image]',0)
  await js("document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))")
  await wait("!document.querySelector('.note-image-menu')")
  await menu('.note-editor img[data-note-image]',0)
  await js("[...document.querySelectorAll('.session-row')].find(row=>row.textContent.includes('另一会话')).click()")
  await wait("document.querySelector('.session-reader h2')?.textContent==='另一会话'")
  await wait("!document.querySelector('.note-image-menu')")
  assert.equal(copies.length,4,'switching sessions must not copy the previous image')
  await js("[...document.querySelectorAll('.session-row')].find(row=>row.textContent.includes('图片测试')).click()")
  await wait("document.querySelector('.session-reader h2')?.textContent==='图片测试'")
  await click('.note-tools button:last-child')
  await menu('.note-editor .cm-note-image img',1)
  await copy(5)
  assert.equal((await handlers.notebook(null,'get',session)).body,body,'copy must not edit the note')
  assert.ok(!requests.includes('clipboard-sanitized-write'),'copy uses the authorized host channel')
  if(process.env.NOTE_IMAGE_PREVIEW){await menu('.note-editor .cm-note-image img',0);fs.writeFileSync(process.env.NOTE_IMAGE_PREVIEW,(await wc.capturePage()).toPNG())}
  console.log('Image context menu, PNG/JPEG/WebP, errors, privacy and '+(hosted?'hosted clipboard':'mock clipboard')+' passed')
  win.destroy();app.exit(0)
}).catch(error=>{console.error(error);app.exit(1)})
