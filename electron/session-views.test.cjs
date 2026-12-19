const test=require('node:test')
const assert=require('node:assert/strict')
const {panel}=require('../runtime/tray-panel.cjs')

test('tray routes sessions, keeps titles in a submenu and supports legacy plugins',()=>{
  const clicks=[]
  const tool={id:'viewer',contributes:{provides:'session'},views:true,preview:[
    {title:'A&B\n'+'很长'.repeat(60),agent:'claude',id:'one',updatedAt:1000}
  ]}
  const make=tools=>panel({product:'Desk',desk:true,open:(...args)=>clicks.push(args),tools,now:1501000})
  const menu=make([tool])
  menu.find(r=>r.label==='会话 · 最近更新').click()
  const item=menu.find(r=>r.label==='继续阅读').submenu[0]
  assert.match(item.label,/^A&&B .+… +· +claude +· +25m$/)
  item.click()
  assert.deepEqual(clicks,[['viewer','recent'],['viewer',null,{agent:'claude',id:'one'}]])
  assert.equal(make([]).some(r=>r.label==='继续阅读'),false)
  assert(make([{...tool,views:false}]).some(r=>r.label==='打开会话'))
})

test('list view and transcript mode persist independently and preserve unknown preferences',async t=>{
  const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os')
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'sessions-pref-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  const file=path.join(dir,'settings.json')
  await fs.writeFile(file,JSON.stringify({finalOnly:false,keep:123}))
  const methods={},events=[]
  const start=()=>require('./backend.cjs').start({dir,handle:(key,fn)=>methods[key]=v=>fn(null,v),emit:(...args)=>events.push(args)})
  await start()
  assert.equal(await methods['list-view'](),'projects')
  assert.equal(await methods.mode(),false)
  await methods['list-view']('recent')
  await methods.mode(true)
  await start()
  assert.equal(await methods['list-view']('invalid'),'recent')
  assert.deepEqual(events,[['list-view','recent'],['mode',true]])
  assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')),{keep:123,listView:'recent',finalOnly:true})
})

test('notebook auto-sort is shared, persists and applies to cross-session toggles',async t=>{
  const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os')
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'sessions-note-pref-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  const methods={},events=[]
  const start=()=>require('./backend.cjs').start({dir,handle:(key,fn)=>methods[key]=(...args)=>fn(null,...args),emit:(...args)=>events.push(args)})
  await start()
  assert.equal(await methods['note-auto-sort'](),true)
  const session={provider:'codex',id:'sample',title:'示例'}
  const blank=await methods.notebook('get',session)
  let note=await methods.notebook('save',session,{revision:blank.revision,body:'- [ ] 甲\n- [ ] 乙\n- [x] 丙\n'})
  note=await methods.notebook('toggle',session,{revision:note.revision,pos:note.items[0].pos})
  assert.equal(note.body,'- [ ] 乙\n- [x] 甲\n- [x] 丙\n')
  await methods['note-auto-sort'](false)
  note=await methods.notebook('toggle',session,{revision:note.revision,pos:note.items[0].pos})
  assert.equal(note.body,'- [x] 乙\n- [x] 甲\n- [x] 丙\n')
  await start()
  assert.equal(await methods['note-auto-sort'](),false)
  await methods['note-auto-sort'](true)
  assert.equal((await methods.notebook('get',session)).body,note.body,'changing the setting must not rewrite notes')
  note=await methods.notebook('toggle',session,{revision:note.revision,pos:note.items[1].pos})
  assert.equal(note.body,'- [ ] 甲\n- [x] 乙\n- [x] 丙\n')
  assert.deepEqual(events.filter(x=>x[0]==='note-auto-sort'),[['note-auto-sort',false],['note-auto-sort',true]])
})

test('session content default persists, broadcasts and preserves other settings',async t=>{
  const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os')
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'sessions-content-pref-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  const file=path.join(dir,'settings.json'),methods={},events=[]
  await fs.writeFile(file,JSON.stringify({listView:'recent',keep:123}))
  const start=()=>require('./backend.cjs').start({dir,handle:(key,fn)=>methods[key]=v=>fn(null,v),emit:(...args)=>events.push(args)})
  await start()
  assert.equal(await methods['session-content-default'](),true)
  assert.equal(await methods['session-content-default'](false),false)
  await start()
  assert.equal(await methods['session-content-default'](),false)
  assert.equal(await methods['session-content-default']('invalid'),false)
  await methods['session-content-default'](true)
  assert.deepEqual(events,[['session-content-default',false],['session-content-default',true]])
  assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')),{listView:'recent',keep:123,showSessionContent:true})
})

test('note pin preferences persist independently and are shared across windows',async t=>{
  const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os')
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'sessions-pin-pref-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  const file=path.join(dir,'settings.json'),methods={},events=[]
  await fs.writeFile(file,JSON.stringify({listView:'recent',keep:123}))
  const start=()=>require('./backend.cjs').start({dir,handle:(key,fn)=>methods[key]=(...args)=>fn(null,...args),emit:(...args)=>events.push(args)})
  await start()
  assert.deepEqual(await methods['note-pin'](),{enabled:false,pendingOnly:false,onePerNote:false})
  await methods['note-pin']({enabled:true})
  await methods['note-auto-sort'](false)
  assert.deepEqual(await methods['note-pin']({pendingOnly:true}),{enabled:true,pendingOnly:true,onePerNote:false})
  assert.deepEqual(await methods['note-pin']({onePerNote:true}),{enabled:true,pendingOnly:true,onePerNote:true})
  await methods['note-pin']({enabled:false})
  await start()
  assert.deepEqual(await methods['note-pin'](),{enabled:false,pendingOnly:true,onePerNote:true})
  await assert.rejects(methods['note-pin']({enabled:'true'}),/无效/)
  await assert.rejects(methods['note-pin']({unexpected:true}),/无效/)
  assert.equal(events.filter(([name])=>name==='note-pin').length,4)
  assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')),{listView:'recent',keep:123,notePin:{enabled:false,pendingOnly:true,onePerNote:true},noteAutoSort:false})
})

test('task copy accepts full multiline text and validates before invoking the clipboard',async t=>{
  const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os')
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'sessions-copy-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  const methods={},calls=[]
  await require('./backend.cjs').start({dir,handle:(key,fn)=>methods[key]=fn,emit:()=>{}})
  const native=(...args)=>{calls.push(args)}
  const text='父任务\n  说明与子任务 🐉'
  await methods['note-copy'](native,text)
  assert.deepEqual(calls,[['copy',text]])
  for(const value of ['', '   ', '含\0空字符', 'x'.repeat(1024*1024+1), null]){
    assert.throws(()=>methods['note-copy'](native,value),/无法复制/)
  }
  assert.equal(calls.length,1)
})

test('image copy only reads an attachment belonging to the selected note',async t=>{
  const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os')
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'session-image-copy-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  const methods={}
  await require('./backend.cjs').start({dir,handle:(name,fn)=>methods[name]=fn,emit:()=>{}})
  const session={provider:'codex',id:'fixture'},other={provider:'codex',id:'other'}
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const src=await methods.notebook(null,'image',session,{ext:'png',base64:png})
  const writes=[],native=(action,value)=>writes.push({action,value})
  await methods['note-copy-image'](native,session,src,png)
  assert.deepEqual(writes,[{action:'copy-image',value:png}])
  await assert.rejects(methods['note-copy-image'](native,other,src,png))
  await assert.rejects(methods['note-copy-image'](native,session,'../../secret.png',png))
  await assert.rejects(methods['note-copy-image'](native,session,src,''))
  assert.equal(writes.length,1)
})
