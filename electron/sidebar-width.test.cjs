const test=require('node:test'),assert=require('node:assert/strict')

function fixture(saved){
  const values=new Map(saved===null?[]:[['desk.sidebar',saved]])
  const win=new EventTarget()
  win.Event=Event;win.innerWidth=0;win.document=new EventTarget()
  const timers=new Map();let nextTimer=0
  win.setTimeout=fn=>{timers.set(++nextTimer,fn);return nextTimer}
  win.clearTimeout=id=>timers.delete(id)
  win.runTimer=()=>{const [id,fn]=timers.entries().next().value;timers.delete(id);fn()}
  win.localStorage={getItem:key=>values.has(key)?values.get(key):null,setItem:(key,value)=>values.set(key,String(value))}
  // Model the host's splitter, which stores its clamped value on resize.
  win.installHost=()=>win.addEventListener('resize',()=>{
    const width=Math.max(215,Math.min(win.innerWidth*.45,Number(win.localStorage.getItem('desk.sidebar'))||360))
    win.localStorage.setItem('desk.sidebar',Math.round(width))
  })
  return win
}

test('hidden HD view restores the default or a previous explicit sidebar width',async()=>{
  const {restoreInitialSidebarWidth}=await import('../src/sidebar-width.mjs')
  for(const [saved,expected] of [[null,'360'],['292','292'],['215','215'],['420','420']]){
    const win=fixture(saved)
    restoreInitialSidebarWidth(win);win.installHost()
    win.localStorage.setItem('desk.sidebar','215') // Host initializes before the view has a size.
    win.innerWidth=1155;win.dispatchEvent(new Event('resize'))
    assert.equal(win.localStorage.getItem('desk.sidebar'),expected,'saved '+saved)
  }
})

test('hidden HD view restores width when it becomes visible without a resize event',async()=>{
  const {restoreInitialSidebarWidth}=await import('../src/sidebar-width.mjs')
  for(const [saved,expected] of [[null,'360'],['292','292'],['215','215']]){
    const win=fixture(saved)
    restoreInitialSidebarWidth(win);win.installHost()
    win.localStorage.setItem('desk.sidebar','215')
    win.runTimer() // The view can remain hidden through the initial check.
    win.innerWidth=1155;win.runTimer()
    assert.equal(win.localStorage.getItem('desk.sidebar'),expected,'saved '+saved)
  }
})

test('a manual or external width change takes priority during initialization',async()=>{
  const {restoreInitialSidebarWidth}=await import('../src/sidebar-width.mjs')
  const manual=fixture(null)
  restoreInitialSidebarWidth(manual)
  manual.document.closest=()=>true
  manual.document.dispatchEvent(new Event('pointerdown'))
  manual.localStorage.setItem('desk.sidebar','260')
  manual.innerWidth=1155;manual.dispatchEvent(new Event('resize'))
  assert.equal(manual.localStorage.getItem('desk.sidebar'),'260')
  const external=fixture('292')
  restoreInitialSidebarWidth(external)
  external.localStorage.setItem('desk.sidebar','380')
  external.innerWidth=1155;external.dispatchEvent(new Event('resize'))
  assert.equal(external.localStorage.getItem('desk.sidebar'),'380')
  const otherWindow=fixture('292')
  restoreInitialSidebarWidth(otherWindow)
  const changed=new Event('storage');changed.key='desk.sidebar'
  otherWindow.dispatchEvent(changed)
  otherWindow.localStorage.setItem('desk.sidebar','215')
  otherWindow.innerWidth=1155;otherWindow.dispatchEvent(new Event('resize'))
  assert.equal(otherWindow.localStorage.getItem('desk.sidebar'),'215')
})
