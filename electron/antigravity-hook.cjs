// The copied observer uses Node builtins only. Never return an agent decision.
const fs=require('node:fs/promises')
const path=require('node:path')
const {homedir}=require('node:os')
const {randomUUID,createHash}=require('node:crypto')
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const folder=path.basename(__filename).startsWith('agy-v2-') ? path.resolve(__dirname,'..','antigravity-events')
  : path.join(process.env.LOCALAPPDATA||process.env.XDG_CACHE_HOME||path.join(homedir(),'.cache'),'hmck','harness-sessions','antigravity-events')

async function record(event,dir=folder){
  const {conversationId:id,rootConversationId,hookEventName,terminationReason,fullyIdle}=event
  if(hookEventName!=='Stop'||typeof id!=='string'||!uuid.test(id)||rootConversationId!==id||fullyIdle!==true)return
  const live=terminationReason==='ERROR'?'failed':terminationReason==='USER_CANCELED'?'stopped':
    !event.error&&['NO_TOOL_CALL','TERMINAL_STEP_TYPE'].includes(terminationReason)?'done':null
  if(!live)return
  const at=Date.now(),file=path.join(dir,id+'.json'),tmp=file+'.'+randomUUID()
  await fs.mkdir(dir,{mode:0o700,recursive:true})
  const prev=await fs.readFile(file,'utf8').then(JSON.parse).catch(()=>null)
  if(prev?.live===live&&at-prev.at<1500)return
  await fs.writeFile(tmp,JSON.stringify({live,at,turnId:randomUUID()}),{flag:'wx',mode:0o600})
  await fs.rename(tmp,file)
}

async function contents(file){
  try{
    const stat=await fs.lstat(file)
    if(!stat.isFile()||stat.size>4*1024*1024)throw Error('请检查 Hook 文件类型和大小')
    return await fs.readFile(file,'utf8')
  }catch(e){if(e.code!=='ENOENT')throw e;return null}
}
async function manage(native,dir,action,home=path.join(process.env.GEMINI_CLI_HOME||homedir(),'.gemini','config'),detect=require('./harness-cli.cjs').findHarness,generation=1){
  const file=path.join(home,'hooks.json'),name='hmck-harness-sessions'
  const original=await contents(file)
  const config=JSON.parse(original===null?'{}':original.replace(/^\uFEFF/,''))
  if(!config||Array.isArray(config)||typeof config!=='object')throw Error('无法合并 hooks.json')
  const present=Object.hasOwn(config,name)
  const prefix=path.join(dir,'hooks',generation===2?'agy-v2-':'agy-')
  // Removal deletes the entire named section. Never infer its ownership
  // from the first command in a mixed v1/v2 array.
  const block=config[name], stop=block?.Stop
  const commandPath=typeof stop?.[0]?.command==='string' &&
    stop[0].command.match(/^"[^"]+" "([^"]+)" --hmck-agy-status$/)?.[1]
  const normalize=value=>process.platform==='win32'?path.normalize(value).toLowerCase():value
  const owned=Array.isArray(stop) && stop.length===1 && Object.keys(block).length===1 &&
    stop[0]?.type==='command' && commandPath && normalize(commandPath).startsWith(normalize(prefix)) &&
    /^[a-f0-9]{16}\.cjs$/.test(normalize(commandPath).slice(normalize(prefix).length))
  if(present && !owned){
    const note='另一个版本或配置目录已注册状态 Hook，或当前配置含混合条目。请先核对原配置。'
    if(action==='status')return {present:true,foreign:true,note}
    throw Error(note)
  }
  if(action==='status')return {present}
  if(!['install','remove'].includes(action))throw Error('无效的 Hook 操作')
  const install=action==='install'
  if(present===install)return {present}
  const source=await contents(__filename)
  const script=prefix+createHash('sha256').update(source).digest('hex').slice(0,16)+'.cjs'
  let command=''
  if(install){
    const node=(await detect('node')).file
    if(!node||!path.isAbsolute(node)||/[\r\n"%$!^&|<>]/.test(node+script)||[node,script].some(p=>p.includes(String.fromCharCode(96))))throw Error('请检查 Node.js 及脚本路径')
    command='"'+node+'" "'+script+'" --hmck-agy-status'
    config[name]={Stop:[{type:'command',command,timeout:3}]}
  }else delete config[name]
  const result=await native('confirm',{type:'question',message:(install?'安装':'移除')+' Antigravity 状态 Hook？',
    detail:[file,command,'仅记录主会话结束状态，不保存正文。修改前备份原配置。'].filter(Boolean).join('\n'),
    buttons:['取消','确认'],defaultId:0,cancelId:0,noLink:true})
  if(result?.response!==1)return {present}
  if(install){
    await fs.mkdir(path.dirname(script),{recursive:true,mode:0o700})
    if(await contents(script)===null)await fs.writeFile(script,source,{flag:'wx',mode:0o600})
    if(await contents(script)!==source)throw Error('Hook 脚本校验失败')
  }
  await fs.mkdir(home,{recursive:true})
  const tmp=file+'.'+randomUUID()+'.tmp'
  try{
    await fs.writeFile(tmp,JSON.stringify(config,null,2)+'\n',{mode:0o600,flag:'wx'})
    if(original!==null)await fs.writeFile(file+'.hmck-'+randomUUID()+'.bak',original,{mode:0o600,flag:'wx'})
    if(await contents(file)!==original)throw Error('配置已变化，请重新核对')
    await fs.rename(tmp,file)
  }finally{await fs.unlink(tmp).catch(()=>{})}
  return {present:install,changed:true}
}
async function main(){
  process.stdin.setEncoding('utf8')
  let input=''
  for await(const part of process.stdin){input+=part;if(input.length>4*1024*1024)return}
  await record(JSON.parse(input))
}
if(require.main===module)main().catch(()=>{})
module.exports={manage,record}
