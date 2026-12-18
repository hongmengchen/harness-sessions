const known=new Set(['working','waiting','idle','done','failed','stopped'])
const lifetime=15*60*1000

function recent(signal,now){
  return signal&&known.has(signal.live)&&Number.isFinite(signal.at)&&now-signal.at>=0&&now-signal.at<lifetime?signal:null
}

// One identifiable session counts once; sub-tasks are not inferred from its transcript.
function summarizeProviders(providers,{codexEvents=new Map(),claudeEvents=new Map(),claudeAgents=[]}={},now=Date.now()){
  const agents=new Map()
  for(const row of claudeAgents){
    if(typeof row.id!=='string'||!known.has(row.live))continue
    if(!agents.has(row.id))agents.set(row.id,new Set())
    agents.get(row.id).add(row.live)
  }
  return providers.map(provider=>{
    const {id,name,status,version,message}=provider
    if(status!=='ready')return {id,name,status,version,message,counts:null,active:[]}
    const sessions=[...new Map((provider.sessions||[]).filter(s=>s&&typeof s.id==='string'&&!s.archived).map(s=>[s.id,s])).values()]
    const lastUpdated=sessions.reduce((latest,session)=>Number.isFinite(session.updatedAt)&&session.updatedAt>latest&&session.updatedAt<=now?session.updatedAt:latest,0)
    const counts={total:sessions.length,working:0,waiting:0,other:0,unknown:0}
    const active=[]
    for(const session of sessions){
      let live='unknown'
      if(id==='codex'){
        const candidates=[recent(codexEvents.get(session.id),now),recent(session.hook,now)].filter(Boolean).sort((a,b)=>b.at-a.at)
        live=candidates[0]?.live||'unknown'
      }else if(id==='claude'){
        const states=agents.get(session.id)
        if(states?.size===1)live=[...states][0]
        else if(!states?.size)live=recent(claudeEvents.get(session.id),now)?.live||'unknown'
      }
      if(live==='working'||live==='waiting'){
        counts[live]++
        active.push({id:session.id,title:session.title||'未命名会话',workspace:session.workspace||'',updatedAt:session.updatedAt||0,live})
      }else if(known.has(live))counts.other++
      else counts.unknown++
    }
    active.sort((a,b)=>Number(b.live==='waiting')-Number(a.live==='waiting')||b.updatedAt-a.updatedAt)
    const cursor=provider.cursor
    const complete=cursor==null||(id==='codex'&&cursor&&typeof cursor==='object'&&cursor.active===false)
    return {id,name,status,version,counts,active,complete,lastUpdated,liveSupported:id!=='antigravity'}
  })
}
module.exports={summarizeProviders}
