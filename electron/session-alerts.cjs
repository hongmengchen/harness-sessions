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
      const changed=new Map()
      for(const [key,row] of latest)if(now-row.at>=ttl)latest.delete(key)
      for(const row of rows){
        const key=row.provider+':'+row.id,old=latest.get(key)
        // Older Codex Hooks may omit the turn id. Correlate a terminal
        // snapshot only with an indexed verdict in that same second.
        const same=old && ((row.turnId && row.turnId===old.turnId) ||
          (row.provider==='codex' && !!row.indexed!==!!old.indexed &&
           (!row.turnId || !old.turnId) && terminal.has(row.live) && terminal.has(old.live) &&
           Math.floor(row.at/1000)===Math.floor(old.at/1000)))
        if(same && terminal.has(old.live) && !(old.live==='done' && row.live==='failed'))continue
        if(same && row.indexed)row.at=Math.max(row.at,old.at)
        if(old && row.at<old.at)continue
        if(old && old.live===row.live && old.turnId===row.turnId){
          old.at=row.at
          continue
        }
        remember(latest,key,row)
        changed.set(key,row)
      }
      const order=['waiting','failed','done']
      const fresh=[...changed.values()].filter(row=>Object.hasOwn(labels,row.live))
        .sort((a,b)=>order.indexOf(a.live)-order.indexOf(b.live)||b.at-a.at).slice(0,12)
      const alerts=[]
      for(const {provider,id,live} of fresh){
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
