import React,{useEffect,useRef,useState} from 'react'
import {Activity,ArrowUpRight,CheckSquare,Clock3,Layers3,RefreshCw} from 'lucide-react'
import {api} from './api.js'
import './session-overview.css'

const time=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit'})
const recentTime=new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})
const cleanError=e=>String(e?.message||e).replace(/^Error invoking remote method '[^']+': Error: /,'')

export function SessionOverview({notes,logo,onOpen}){
  const [data,setData]=useState(null),[error,setError]=useState(''),[refreshing,setRefreshing]=useState(false)
  const reload=useRef(()=>{})
  useEffect(()=>{
    let active=true,reading=false
    async function load(force=false){
      if(reading||(!force&&document.hidden))return
      reading=true;setRefreshing(true)
      try{const value=await api.overview();if(active){setData(value);setError('')}}
      catch(e){if(active)setError(cleanError(e))}
      finally{reading=false;if(active)setRefreshing(false)}
    }
    reload.current=()=>load(true)
    load(true)
    const timer=setInterval(()=>load(),30000)
    const visible=()=>{if(!document.hidden)load()}
    document.addEventListener('visibilitychange',visible)
    window.addEventListener('focus',visible)
    return()=>{active=false;clearInterval(timer);document.removeEventListener('visibilitychange',visible);window.removeEventListener('focus',visible);reload.current=()=>{}}
  },[])
  const providers=data?.providers||[],ready=providers.filter(p=>p.counts)
  const supported=ready.filter(p=>p.liveSupported)
  const sum=key=>ready.reduce((total,p)=>total+(p.counts?.[key]||0),0)
  const todos=notes.loaded&&!notes.error?notes.allRows.reduce((total,row)=>total+(row.items||[]).filter(item=>!item.done).length,0):null
  const amount=value=>value==null?'—':value.toLocaleString('zh-CN')
  const cards=[
    {key:'working',label:'处理中',caption:'已识别的会话',icon:Activity,value:supported.length?sum('working'):null},
    {key:'waiting',label:'等待操作',caption:'需要审批或回复',icon:Clock3,value:supported.length?sum('waiting'):null},
    {key:'total',label:'未归档会话',caption:'已读取的来源',icon:Layers3,value:ready.length?sum('total'):null},
    {key:'todo',label:'笔记待办',caption:'未完成 · 共享笔记只计一次',icon:CheckSquare,value:todos}
  ]
  return <main className="overview" aria-label="Harness 统计">
    <div className="overview-content">
      <header className="overview-heading"><div><p className="overview-eyebrow">HARNESS OVERVIEW</p><h2>会话统计</h2><p>一眼查看各个 Harness 的工作状态</p></div>
        <button type="button" className="overview-refresh" aria-label="刷新统计" disabled={refreshing} onClick={()=>reload.current()}><RefreshCw size={15} className={refreshing?'spin':''}/>{refreshing?'正在更新':'刷新'}</button>
      </header>
      <div className="overview-meta"><span>全部项目 · 未归档会话</span><span>{data?.checkedAt?'更新于 '+time.format(data.checkedAt):refreshing?'正在读取统计…':'尚未读取'}</span></div>
      {error&&<div className="overview-warning" role="alert">{data?'更新失败，以下是上次结果：':'无法读取统计：'}{error}</div>}
      {notes.error&&<div className="overview-warning" role="alert">部分笔记无法读取，暂不计算待办总数。</div>}
      <section className="overview-metrics" aria-label="汇总指标">{cards.map(({key,label,caption,icon:Icon,value})=><div className={'overview-metric metric-'+key} key={key}>
        <div className="overview-metric-label"><Icon size={16}/><span>{label}</span></div><strong data-overview-total={key}>{amount(value)}</strong><small>{caption}</small>
      </div>)}</section>
      <div className="overview-section-heading"><div><h3>各 Harness</h3><p>按会话统计，未识别状态不会算作空闲</p></div>{ready.length>0&&<span>{amount(sum('unknown'))} 个状态未知</span>}</div>
      {!data&&refreshing&&<p className="overview-empty" role="status">正在读取本机 Harness 状态…</p>}
      <section className="overview-providers" aria-label="各 Harness 统计">{providers.map(provider=><Provider key={provider.id} provider={provider} logo={logo} onOpen={onOpen}/>)}</section>
      <p className="overview-footnote">处理中和等待操作以可识别的会话为单位，不代表子任务数量。Codex 与 Claude 状态依赖本机进程或最近 15 分钟的状态信号，可能不完整或延迟；在左侧选择对应 Harness 可查看状态 Hook 设置。Antigravity 暂不提供可确认的运行中状态。笔记待办包含归档或来源缺失的笔记，共享笔记只计一次。</p>
    </div>
  </main>
}

function Provider({provider,logo,onOpen}){
  const {counts,liveSupported,active=[],complete,lastUpdated}=provider
  const available=provider.status==='ready'&&counts
  const amount=value=>value==null?'—':value.toLocaleString('zh-CN')
  const ratio=value=>counts?.total?100*value/counts.total:0
  return <article className="overview-provider" data-overview-provider={provider.id}>
    <div className="overview-provider-head"><div className="overview-provider-identity">{logo(provider.id)}<div><h4>{provider.name}</h4><small>{provider.version?'v'+provider.version:'本机会话'}</small></div></div>
      <span className={'overview-provider-state '+(available?'ready':'unavailable')}>{available?'已读取':provider.status==='unavailable'?'未发现':'读取失败'}</span></div>
    {!available?<p className="overview-provider-unavailable">{provider.message||'无法读取该 Harness 的会话。'}</p>:<>
      <div className="overview-provider-counts">
        {[['total','会话',counts.total],['working','处理中',liveSupported?counts.working:null],['waiting','等待操作',liveSupported?counts.waiting:null]].map(([key,label,value])=><div key={key}><strong data-overview-count={key}>{amount(value)}</strong><span>{label}</span></div>)}
      </div>
      <div className="overview-bar" role="img" aria-label={liveSupported?`处理中 ${counts.working}，等待操作 ${counts.waiting}，状态未知 ${counts.unknown}`:`${amount(counts.total)} 个会话，运行状态未知`}>
        <span className="working" style={{width:ratio(counts.working)+'%'}}/><span className="waiting" style={{width:ratio(counts.waiting)+'%'}}/><span className="other" style={{width:ratio(counts.other)+'%'}}/>
      </div>
      <p className="overview-coverage">{liveSupported?`${amount(counts.unknown)} 个状态未知`:'运行状态暂不可确认'}{!complete?' · 列表尚未完整读取':''}{lastUpdated?' · 最近更新 '+recentTime.format(lastUpdated):''}</p>
      {active.length>0?<div className="overview-active"><h5>正在处理或等待</h5>{active.slice(0,4).map(session=><button type="button" key={session.id} title={session.workspace||session.title} onClick={()=>onOpen(provider,session)}>
        <span className={'overview-live-dot '+session.live}/><span>{session.title}</span><small>{session.live==='waiting'?'等待操作':'处理中'}</small><ArrowUpRight size={13}/>
      </button>)}{active.length>4&&<p>另有 {active.length-4} 个会话</p>}</div>:<p className="overview-provider-empty">{liveSupported?'暂无可识别的进行中会话':'暂无法显示正在处理的会话'}</p>}
    </>}
  </article>
}
