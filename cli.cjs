#!/usr/bin/env node
const {run,usage,projectKey}=require('./runtime/terminal.cjs')
const {spawn}=require('node:child_process')
const adapter={
 home:'list',commands:['list','read','inspect','resume'],
 help:'list [--search TEXT] [--page N] [--limit N] | read [--latest] [--final] [--cursor JSON] | inspect | resume  [--agent codex|claude|antigravity] [--id ID]',
 hints:'Enter 阅读   / 搜索   c Codex   d Claude Code   g Antigravity   a 全部   n 下一页   p 上一页',
 keys:{c:'codex',d:'claude',g:'antigravity',a:'all',n:'more',p:'prev'},
 async query(call,cmd,o){
 const agent=['codex','claude','antigravity','all'].includes(cmd)?cmd:o.agent||'all'
 if(!['codex','claude','antigravity','all'].includes(agent))usage('agent: codex | claude | antigravity')
 const page=Math.max(1,Number(o.page||1)+(cmd==='more'?1:cmd==='prev'?-1:0)),limit=Number(o.limit||40)
 if(!Number.isSafeInteger(page)||!Number.isSafeInteger(limit)||limit<1||limit>200||page>10000)usage('invalid page or limit')
 const detail=['read','inspect','resume'].includes(cmd)
 if(detail&&(!o.id||agent==='all'))usage('--id and --agent required')
 const {providers,projects=[]}=await call('harness-list')
 const root=o.project&&projectKey(o.project)
 const scoped=new Set(projects.filter(p=>root&&p.roots.some(dir=>projectKey(dir)===root)).map(p=>p.id))
 const projectNames=new Map(projects.map(p=>[p.id,p.name]))
 const items=[],sources=[]
 for(const p of providers.filter(x=>agent==='all'||x.id===agent)){
 sources.push({id:p.id,status:p.status,message:p.message})
 if(p.status!=='ready')continue
 let batch=p,count=0
 const seen=new Set()
 for(;;){
 for(const s of batch.sessions){
 if(root&&!scoped.has(s.projectId)&&![s.workspace,s.mainRoot].some(dir=>{
   if(!dir)return false
   const key=projectKey(dir)
   return key===root||key.startsWith(root+require('node:path').sep)
 }))continue
 if(detail){
 if(s.id!==o.id)continue
 if(cmd==='inspect')return call('harness-inspect',agent,s.id)
 if(cmd==='resume'){
 if(s.canResume===false)usage('仅支持继续 Antigravity CLI 会话')
 if(!process.stdin.isTTY||!process.stdout.isTTY||o.json||!/^[\w-]{1,128}$/.test(s.id))usage('resume requires a terminal and a valid session')
 await new Promise((resolve,reject)=>{
 const child=spawn(agent==='antigravity'?'agy':agent,agent==='codex'?['resume',s.id]:['--resume',s.id],{cwd:s.workspace||undefined,stdio:'inherit',shell:false})
 child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(Error('Agent exited '+code)))
 })
 return {resumed:s.id}
 }
 let cursor=null
 if(o.cursor){try{cursor=JSON.parse(o.cursor)}catch{usage('--cursor expects JSON')}}
 return call('harness-read',agent,s.id,cursor,!!o.final,...(o.latest?['latest']:[]))
 }
 if(o.search&&![s.title,s.workspace,projectNames.get(s.projectId)].some(v=>v?.toLowerCase().includes(o.search.toLowerCase())))continue
 items.push({...s,agent:p.id});count++
 }
 if(batch.cursor==null||(!detail&&count>page*limit))break
 const cursor=JSON.stringify(batch.cursor)
 if(seen.has(cursor))throw Error('重复分页游标')
 seen.add(cursor)
 batch=await call('harness-more',p.id,batch.cursor,'')
 }
 }
 if(detail)throw Error('会话不存在或本地 Agent 不可用')
 items.sort((a,b)=>b.updatedAt-a.updatedAt)
 return {sources,agent,page,more:items.length>page*limit,sessions:items.slice((page-1)*limit,page*limit)}
 },
 rows(name,data,o){
 if(!data.sessions){
 const list=data.messages?.map(value=>({value,label:value.role+'   '+(value.text||JSON.stringify(value))}))
 if(list && o.latest && data.cursor!=null)list.unshift({label:'↑ 加载更早消息',next:'read',opts:{cursor:JSON.stringify(data.cursor)}})
 return list
 }
 o.agent=data.agent;o.page=String(data.page)
 return data.sessions.map(s=>({label:s.agent.padEnd(9)+'  '+s.title+'   '+s.workspace,next:'read',opts:{id:s.id,agent:s.agent,latest:true,cursor:null}}))
 }
}
if(require.main===module)run(__dirname,adapter)
module.exports=adapter
