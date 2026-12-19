const fs = require('node:fs/promises')
const path = require('node:path')
const { turnSignals } = require('./codex-index.cjs')
const { notebook } = require('./notebook.cjs')

const agents = {codex:'Codex',claude:'Claude Code',antigravity:'Antigravity'}
const labels = {waiting:'等待确认',failed:'执行失败',done:'本轮结束'}
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const ttl = 15*60*1000
const terminal = new Set(['done','failed','stopped'])

// Files are replaced atomically by the opt-in observers. No watches, directory
// creation or log parsing. Ignore broken snapshots independently.
async function snapshots(dir,provider,since,now) {
  const folder=path.join(dir,provider+'-events')
  const rows=[]
  try {
    if(!(await fs.lstat(folder)).isDirectory())return rows
    const files=(await fs.readdir(folder,{withFileTypes:true})).filter(file=>
      file.isFile() && file.name.endsWith('.json') && uuid.test(file.name.slice(0,-5)))
    async function read({name}){
      try {
        const file=path.join(folder,name)
        const stat=await fs.lstat(file)
        if(!stat.isFile() || stat.nlink!==1 || stat.size>4096 || stat.mtimeMs<since-1000)return
        const {live,at,turnId}=JSON.parse(await fs.readFile(file,'utf8'))
        if(!Number.isSafeInteger(at)||at<=since||at>now||now-at>=ttl)return
        if(!terminal.has(live)&&live!=='waiting'&&live!=='working')return
        rows.push({provider,id:name.slice(0,-5),at,live,turnId:typeof turnId==='string'&&uuid.test(turnId)?turnId:null})
      } catch { /* transient or malformed snapshot */ }
    }
    for(let i=0;i<files.length;i+=16)await Promise.all(files.slice(i,i+16).map(read))
  } catch { /* optional observer not installed */ }
  return rows
}

function remember(map,key,value) {
  map.delete(key)
  map.set(key,value)
  if(map.size>1024)map.delete(map.keys().next().value)
}

function sameTurn(a,b) {
  if(a.turnId && b.turnId)return a.turnId===b.turnId
  if(!a.turnId && !b.turnId && a.at===b.at && a.live===b.live)return true
  if(!terminal.has(a.live)||!terminal.has(b.live))return a.live===b.live && a.turnId===b.turnId
  // Stop can precede the SQLite commit by a fraction of a second. Its
  // timestamp may straddle the boundary where SQLite rounds down.
  return a.provider==='codex' && Math.abs(a.at-b.at)<=1000
}

function prefer(old,row) {
  if(!old)return row
  if(sameTurn(old,row)){
    if(terminal.has(old.live)){
      // Retain the indexed identity so a distinct, fast next turn still wins.
      if(!old.turnId && row.turnId && old.live===row.live)return {...row,at:Math.max(old.at,row.at)}
      // An interruption or failure vetoes the generic Stop snapshot.
      if(old.live!=='done' || !['failed','stopped'].includes(row.live))return old
    }
    if(row.indexed)row.at=Math.max(old.at,row.at)
  }
  if(row.at<old.at || (row.at===old.at && old.indexed && !row.indexed))return old
  return row
}

function createSessionAlerts(dir,{signals=turnSignals,notes=notebook(dir),clock=Date.now}={}) {
  const latest=new Map(),plainNotes=new Map()
  let first,previous,reading=false
  return async function poll(sinceMs){
    const now=clock()
    if(reading || !Number.isSafeInteger(sinceMs) || sinceMs<=0 || sinceMs>now)return []
    reading=true
    try {
      // Codex commits its verdict with second precision and can lag a Hook.
      // Overlap successive HD polls, never cross the original startup bound
      // or replay an interval while the plugin was disabled.
      if(first===undefined || sinceMs>previous+1000)first=sinceMs
      const since=Math.max(first,sinceMs-15000,now-ttl)
      previous=now
      const rows=[]
      for(const provider of Object.keys(agents))rows.push(...await snapshots(dir,provider,since,now))
      try {
        for(const row of await signals(since)){
          if(typeof row?.id!=='string'||!uuid.test(row.id)||typeof row.turnId!=='string'||!uuid.test(row.turnId)||
            !terminal.has(row.live)||!Number.isSafeInteger(row.at)||row.at<=since||row.at>now)continue
          rows.push({provider:'codex',id:row.id,turnId:row.turnId,at:row.at,live:row.live,indexed:true})
        }
      } catch { /* missing or older Codex database; Hooks still work */ }
      // Merge both sources before updating delivery state. Otherwise a stale
      // hook and the latest indexed turn can alternate on every overlap.
      const current=new Map()
      for(const row of rows){
        const key=row.provider+':'+row.id
        current.set(key,prefer(current.get(key),row))
      }
      for(const [key,row] of latest)if(now-row.at>=ttl)latest.delete(key)
      const fresh=[]
      for(const [key,row] of current){
        const old=latest.get(key)
        const next=prefer(old,row)
        if(next!==old){
          next.delivered=old?.live===next.live && sameTurn(old,next) && old.delivered
          remember(latest,key,next)
        }
        if(!next.delivered && next.at>since && Object.hasOwn(labels,next.live))fresh.push(next)
      }
      const order=['waiting','failed','done']
      fresh.sort((a,b)=>order.indexOf(a.live)-order.indexOf(b.live)||b.at-a.at)
      const alerts=[]
      for(const row of fresh.slice(0,12)){
        const {provider,id,live}=row
        row.delivered=true
        const data={provider,id,status:live}
        let message=labels[live]
        if(live==='done'){
          try {
            const note=await notes('reminder',{provider,id},{includeOwner:true})
            if(Number.isSafeInteger(note?.count)&&note.count>0){
              data.focusNote=true
              data.count=note.count
              message+=' · '+note.count+' 项待办'
            }else if(note?.count===0 && note.revision){
              const key=note.noteId || provider+':'+id
              if(plainNotes.get(key)!==note.revision){
                remember(plainNotes,key,note.revision)
                data.focusNote=true
                data.count=0
                message+=' · 查看笔记'
              }
            }
          } catch { /* a note conflict must not suppress completion */ }
        }
        alerts.push({title:agents[provider],message,data})
      }
      return alerts
    } finally { reading=false }
  }
}

module.exports={createSessionAlerts}
