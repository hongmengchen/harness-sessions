// Standalone Claude Code observer. No network, hook decisions or transcript content.
const fs=require('node:fs/promises')
const path=require('node:path')
const {randomUUID}=require('node:crypto')
const {homedir}=require('node:os')
const folder=path.basename(__filename).startsWith('claude-v2-hook-') ? path.resolve(__dirname,'..','claude-events')
  : path.join(process.env.LOCALAPPDATA||process.env.XDG_CACHE_HOME||path.join(homedir(),'.cache'),
  'hmck','harness-sessions','claude-events')
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const events={
  UserPromptSubmit:'',PermissionRequest:'',PreToolUse:'^AskUserQuestion$',
  Notification:'^(permission_prompt|elicitation_dialog|elicitation_url_dialog|agent_needs_input|elicitation_complete|elicitation_response)$',
  PostToolUse:'',PostToolUseFailure:'',Stop:'',StopFailure:'',Interrupt:''
}

async function record(event,dir=folder){
  const {session_id:id,hook_event_name:name,notification_type:kind}=event
  if(typeof id!=='string'||!uuid.test(id)||event.agent_id||!Object.hasOwn(events,name))return
  if(name==='Notification'&&!new RegExp(events.Notification).test(kind))return
  if(name==='PreToolUse'&&event.tool_name!=='AskUserQuestion')return
  const at=Date.now()
  const file=path.join(dir,id+'.json'), lock=file+'.lock', tmp=file+'.'+randomUUID()+'.tmp'
  await fs.mkdir(dir,{recursive:true,mode:0o700})
  for(let i=0;;i++){
    try{await fs.mkdir(lock);break}catch(error){
      if(error.code!=='EEXIST'||i>=20)return
      if(!i&&at-(await fs.stat(lock).catch(()=>null))?.mtimeMs>5000)await fs.rmdir(lock).catch(()=>{})
      await new Promise(r=>setTimeout(r,10))
    }
  }
  try{
    let prev
    try{prev=JSON.parse(await fs.readFile(file,'utf8'))}catch{}
    if(prev?.at>at)return
    const turn=typeof event.turn_id==='string'&&uuid.test(event.turn_id)?event.turn_id:null
    const start=name==='UserPromptSubmit'
    if(!start&&turn&&prev?.nativeTurn&&turn!==prev.turnId)return
    const resume=name==='PostToolUse'||name==='PostToolUseFailure'||(name==='Notification'&&['elicitation_response','elicitation_complete'].includes(kind))
    const live=start||resume?'working':({Stop:'done',StopFailure:'failed',Interrupt:'stopped'})[name]||'waiting'
    if(resume && (prev?.live!=='waiting'||(prev.question&&event.tool_name!=='AskUserQuestion')))return
    if(!start&&['failed','done','stopped'].includes(prev?.live)&&
       (name==='Notification'||name==='Stop'&&prev.live!=='done'))return
    const next={at,live,turnId:turn||(!start&&uuid.test(prev?.turnId)&&prev.turnId)||randomUUID(),
      nativeTurn:!!turn||(!start&&prev?.nativeTurn===true),
      question:live==='waiting'&&(event.tool_name==='AskUserQuestion'||prev?.question===true)}
    await fs.writeFile(tmp,JSON.stringify(next),{flag:'wx',mode:0o600})
    await fs.rename(tmp,file)
  }finally{
    await fs.unlink(tmp).catch(()=>{})
    await fs.rmdir(lock).catch(()=>{})
  }
}
// Read only the small local status signals written by this hook. Missing,
// expired or malformed signals never imply that a session is idle.
async function recentEvents(dir=folder,now=Date.now()){
  const files=await fs.readdir(dir,{withFileTypes:true}).catch(()=>[])
  const result=new Map()
  await Promise.all(files.filter(file=>file.isFile()&&file.name.endsWith('.json')&&uuid.test(file.name.slice(0,-5))).map(async file=>{
    try{
      const full=path.join(dir,file.name),info=await fs.stat(full)
      if(info.size>4096)return
      const data=JSON.parse(await fs.readFile(full,'utf8')),age=now-data.at
      if(Number.isFinite(data.at)&&age>=0&&age<15*60*1000&&['working','waiting','done','failed','stopped'].includes(data.live))
        result.set(file.name.slice(0,-5),{live:data.live,at:data.at})
    }catch{}
  }))
  return result
}
async function main(){
  process.stdin.setEncoding('utf8')
  let body='',large=false
  for await(const part of process.stdin){
    if(body.length+part.length>2**20)large=true
    if(!large)body+=part
  }
  if(!large)await record(JSON.parse(body))
}
if(require.main===module)main().catch(()=>{})
module.exports={record,events,recentEvents}
