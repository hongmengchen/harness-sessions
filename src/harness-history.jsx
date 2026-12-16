import React, { lazy, Suspense, useLayoutEffect, useEffect, useMemo, useRef, useState } from 'react'
import { Archive, Clock3, Folders, ChevronDown, ChevronRight, Folder, FolderOpen, GitBranch, RefreshCw, Search } from 'lucide-react'
import brand from '../assets/icon.svg'
import './harness-history.css'

import { api } from './api.js'
import codex from '../assets/agents/codex.png'
import claude from '../assets/agents/claude.png'
import antigravity from '../assets/agents/antigravity.png'

const logos = { codex, claude, antigravity }
function AgentLogo({ id, name = '', unavailable = false }) {
  return <img className="agent-logo" src={logos[id]} alt={name} data-provider={id} data-unavailable={unavailable}/>
}
const Transcript = lazy(() => import('./session-transcript.jsx'))
const liveLabels = { working: '处理中', waiting: '等待操作', idle: '空闲', done: '本轮已完成', failed: '报错', stopped: '已停止', unknown: '实时状态未知' }
const turnLabels = { completed: '最近一轮已完成', failed: '最近一轮有错误', stopped: '最近一轮已停止', interrupted: '历史记录未确认结束', inProgress: '最近一轮有进行中记录' }
const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' })

function workspaceKey(workspace) {
  if (!workspace) return 'unknown'
  const windows = /^([a-z]:[\\/]|\\\\)/i.test(workspace)
  const normalized = windows ? workspace.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '').replaceAll('\\', '/').toLowerCase() : workspace
  return normalized.replace(/\/+$/, '') || '/'
}

function shortWorkspace(workspace) {
  return workspace.split(/[\\/]/).filter(Boolean).at(-1) || workspace || '未知工作目录'
}

function ipcMessage(error) {
  return error.message.replace(/^Error invoking remote method '[^']+': Error: /, '')
}

function CopyRef({ value, label = value }) {
  const [feedback, setFeedback] = useState('')
  const timer = useRef(null)
  useEffect(() => () => clearTimeout(timer.current), [])

  async function copy() {
    clearTimeout(timer.current)
    try {
      await api.copyRef(value)
      setFeedback('已复制')
    } catch {
      setFeedback('复制失败')
    }
    timer.current = setTimeout(() => setFeedback(''), 2200)
  }

  return <span className="session-ref">
    <button type="button" className="session-ref-value" onClick={copy} title={`点击复制 ${value}`} aria-label={`复制 ${value}`}><code>{label}</code></button>
    <span className="session-copy-feedback" role="status">{feedback}</span>
  </span>
}

function SessionReader({ session, finalOnly, onModeChange }) {
  const [linkError,setLinkError]=useState("")
  const [observed, setObserved] = useState(null)
  const [changed, setChanged] = useState(false)
  const [lastActivity, setLastActivity] = useState(0)
  const [transcriptVersion, setTranscriptVersion] = useState(0)
  const [inspectionFailed, setInspectionFailed] = useState(false)

  useEffect(() => {
    let active = true
    let reading = false
    let revision = null
    async function poll() {
      if (reading || document.hidden) return
      reading = true
      try {
        const state = await api.inspect(session.provider, session.id)
        if (!active) return
        if (state.revision && revision && state.revision !== revision) {
          setChanged(true)
          setLastActivity(Date.now())
        }
        if (state.revision) revision = state.revision
        setInspectionFailed(false)
        setObserved(state)
      } catch {
        if (active) { setObserved(null); setInspectionFailed(true) }
      } finally {
        reading = false
      }
    }
    poll()
    const timer = setInterval(poll, 6000)
    document.addEventListener('visibilitychange', poll)
    return () => {
      active = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', poll)
    }
  }, [session.provider, session.id])

  const process = observed?.process
  const worktree = observed?.worktree
  const recorded = observed?.recordedBranch || session.recordedBranch
  const currentRef = worktree?.branch || worktree?.commit
  const ref = currentRef || recorded
  const shortRef = worktree?.commit && !worktree.branch ? worktree.commit.slice(0, 12) : ref
  const worktreeLabel = ref && !currentRef ? '会话记录分支' : worktree?.linked ? 'Git worktree' : 'Git 主工作树'
  const updating = observed && Date.now() - lastActivity < 15000
  return <section className="session-reader" aria-label="会话内容">
    <div className="session-reader-heading">
      <div className="session-reader-title">
        {window.desk.route&&<>{session.canResume !== false && <button onClick={()=>window.desk.route("resume",{agent:session.provider,id:session.id,project:session.workspace}).catch(e=>setLinkError(e.message))}>终端继续</button>}
        {session.workspace&&<button onClick={()=>window.desk.route("git",{project:worktree?.root||session.workspace}).catch(e=>setLinkError(e.message))}>Git</button>}</>}
        {linkError&&<small role="alert">{linkError}</small>}<h2 title={session.title}>{session.title}</h2>
        <span className="session-live" data-status={observed?.live}>
          <i className="dot"/>{liveLabels[observed?.live] || (inspectionFailed ? '状态暂不可用' : '正在读取状态…')}
        </span>
      </div>
      <div className="session-reader-context">
        <span className="session-source"><AgentLogo id={session.provider}/>{session.providerName}</span>
        {(ref || worktree) && <div className="session-worktree" title={worktree?.root || session.workspace}>
          <GitBranch size={14}/><span>{worktreeLabel}</span>
          {worktree?.commit && !worktree.branch && <span>分离 HEAD</span>}
          {ref && <CopyRef key={ref} value={ref} label={shortRef}/>}
        </div>}
        {process?.kind === 'background' && <span className="session-live">{process.alive ? '后台进程运行中' : '后台会话 · 进程未运行'}</span>}
      </div>
      <div className="session-reader-controls">
        <div className="session-view-options" role="group" aria-label="会话消息范围">
          <button type="button" aria-pressed={finalOnly} onClick={() => onModeChange(true)}>最终消息</button>
          <button type="button" aria-pressed={!finalOnly} onClick={() => onModeChange(false)}>完整记录</button>
        </div>
        {changed && <button className="session-updated" title={updating ? '历史记录有更新' : undefined} onClick={() => { setChanged(false); setTranscriptVersion(value => value + 1) }}><RefreshCw size={13}/>查看新增记录</button>}
        <details className="session-details">
          <summary>详情<ChevronDown size={13}/></summary>
          <dl>
            <dt>会话目录</dt><dd>{session.workspace || '未知工作目录'}</dd>
            {worktree && <><dt>工作树</dt><dd>{worktree.root}</dd></>}
            {recorded && recorded !== worktree?.branch && ref !== recorded && <><dt>会话记录分支</dt><dd><CopyRef key={recorded} value={recorded}/></dd></>}
            {turnLabels[observed?.turn] && <><dt>最近一轮</dt><dd>{turnLabels[observed.turn]}</dd></>}
            {process && <><dt>进程</dt><dd>{process.kind === 'background' ? '后台会话' : '交互会话'} · {process.alive ? '运行中' : '未运行'}{process.waitingFor && ` · ${process.waitingFor}`}</dd></>}
          </dl>
        </details>
      </div>
    </div>
    {session.summaryOnly ? <p className="session-reader-notice">仅找到 Antigravity 会话摘要，当前设备没有可读的本地对话记录。</p> :
    <Suspense fallback={<div className="session-reader-scroll" aria-busy="true"><p className="session-reader-notice" role="status">正在读取会话内容…</p></div>}>
      <Transcript key={`${finalOnly}:${transcriptVersion}`} finalOnly={finalOnly} provider={session.provider} id={session.id}/>
    </Suspense>}
  </section>
}

function projectGroups(projects, sessions) {
  const groups = new Map(projects.map(project => [project.id, { ...project, named: true, sessions: [] }]))
  for (const session of sessions) {
    const id = session.projectId || `directory:${workspaceKey(session.workspace)}`
    if (!groups.has(id)) groups.set(id, {
      id, name: id === 'unassigned' ? '未归入项目' : shortWorkspace(session.workspace),
      roots: id === 'unassigned' || !session.workspace ? [] : [session.workspace], sessions: []
    })
    groups.get(id).sessions.push(session)
  }
  return [...groups.values()]
}

function SessionGroup({ group, expanded, selected, selectSession, toggle }) {
  const [limit, setLimit] = useState(5)
  const visible = Math.max(limit, selected ? group.sessions.findIndex(s => s.key === selected.key) + 1 : 0)
  return <div className="session-group">
    <button className="session-project" aria-expanded={expanded} onClick={toggle} title={group.roots.join('\n') || group.name}>
      {expanded ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}
      {expanded ? <FolderOpen size={16}/> : <Folder size={16}/>}
      <strong>{group.name}</strong><small>{group.sessions.length}</small>
    </button>
    {expanded && (group.sessions.length ? group.sessions.slice(0, visible).map(session => <SessionRow key={session.key} session={session} selected={selected} selectSession={selectSession}/>) : <p className="session-group-empty">已加载的记录中暂无会话</p>)}
    {expanded && group.sessions.length > visible && <button className="session-expand" onClick={() => setLimit(visible + 25)}>展开更多 · 还有 {group.sessions.length - visible} 条</button>}
  </div>
}

const TimeContext = React.createContext(0)
function relativeTime(value, now) {
  if (!Number.isFinite(value) || value <= 0) return '—'
  const minutes = Math.floor((now-value)/60000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return minutes+'m'
  if (minutes < 1440) return Math.floor(minutes/60)+'h'
  return Math.floor(minutes/1440)+'d'
}

function SessionRow({ session, selected, selectSession, project }) {
  const now = React.useContext(TimeContext)
  const time = Number.isFinite(session.updatedAt) && session.updatedAt > 0 && session.updatedAt <= 8640000000000000 ? dateFormat.format(session.updatedAt) : ''
  const info = [session.providerName, time, session.archived && '已归档'].filter(Boolean).join(' · ')
  return <button className="session-row" aria-current={selected?.key === session.key ? 'true' : undefined} onClick={() => selectSession(session.key)} title={`${session.title}\n${info}`}>
    <AgentLogo id={session.provider} name={session.providerName}/>
    <span className="session-subject"><strong>{session.title}</strong>{project && <small>{project}</small>}</span>
    {session.hook?.live === 'working' && <RefreshCw className="spin" size={12} aria-label="处理中"/>}
    {session.summaryOnly && <small>摘要</small>}
    {session.archived && <Archive size={13} aria-label="已归档"/>}
    <time title={time || '更新时间未知'} dateTime={time ? new Date(session.updatedAt).toISOString() : undefined}>
      {time ? relativeTime(session.updatedAt,now) : '—'}
    </time>
  </button>
}

function mergeSessions(first, second) {
  return [...new Map([...first, ...second].map(session => [session.id, session])).values()]
}

async function fetchPages(providers, query, firstSearch = false) {
  return Promise.all(providers.map(async provider => {
    const startSearch = firstSearch || provider.retrySearch
    try {
      const result = await api.more(provider.id, startSearch && !provider.indexed ? null : provider.cursor, query)
      return { ...provider, ...result, sessions: mergeSessions(startSearch ? [] : provider.sessions, result.sessions), pageError: '', retrySearch: false }
    } catch (error) {
      return { ...provider, sessions: startSearch ? [] : provider.sessions, pageError: ipcMessage(error), retrySearch: startSearch }
    }
  }))
}

export function HarnessHistory() {
  const [catalog, setCatalog] = useState({ providers: [], projects: [] })
  const [latestCodex, setLatestCodex] = useState(null)
  const [searched, setSearched] = useState(null)
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(true)
  const [moreBusy, setMoreBusy] = useState(false)
  const [error, setError] = useState('')
  const [provider, setProvider] = useState('')
  const [opened, setOpened] = useState({})
  const [search, setSearch] = useState('')
  const [scope,setScope]=useState('')
  const [scoped, setScoped] = useState(false)
  const [view,setView] = useState('projects')
  const [now,setNow] = useState(Date.now)
  const [visibleCount,setVisibleCount] = useState(60)
  const scroll = useRef(null)
  const positions = useRef({})
  const receivedProject = useRef(false)
  const viewRevision = useRef(0)
  function changeView(next) {
    viewRevision.current++
    setView(next)
    window.desk.invoke('list-view',next).catch(e=>setError(ipcMessage(e)))
  }
  useEffect(()=>{
    const revision = viewRevision.current
    window.desk.invoke('list-view').then(value=>{
      if (viewRevision.current === revision && value === 'recent') setView(value)
    }).catch(e=>setError(ipcMessage(e)))
    const off = window.desk.on('list-view',value=>{viewRevision.current++;setView(value)})
    const fromTray = window.desk.on('session-view',value=>{if(value==='projects'||value==='recent') changeView(value)})
    const tick = ()=>{if(!document.hidden)setNow(Date.now())}
    const timer = setInterval(tick,30000)
    document.addEventListener('visibilitychange',tick)
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',tick);off();fromTray()}
  },[])
  useLayoutEffect(()=>{
    const el=scroll.current
    const key=JSON.stringify([provider,scoped,scope,search])
    const saved=positions.current[view]
    el.scrollTop=saved?.key===key ? saved.top : 0
    el.querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest'})
    return ()=>{positions.current[view]={key,top:el.scrollTop}}
  },[view,provider,scoped,scope,search])

  const catalogRef = useRef(catalog)
  catalogRef.current = catalog
  useEffect(()=>window.desk?.on('project',({project,agent,id,initial,fromTray})=>{
    if (!fromTray) setScope(project || '')
    setScoped(!!project && !id && !agent && !(initial ?? !receivedProject.current))
    receivedProject.current = true
    setSearch('')
    setProvider(agent || '')
    setSelectedKey(id ? agent + ':' + id : '')
    if(fromTray && catalogRef.current.providers.find(p=>p.id===agent)?.sessions.some(s=>s.id===id))return
    if(id&&agent)window.desk.invoke('locate',agent,id).then(session=>setCatalog(prev=>({...prev,providers:prev.providers.map(p=>p.id===agent?{...p,sessions:mergeSessions(p.sessions,[session])}:p)}))).catch(e=>setError(e.message))
  }),[])
  const [selectedKey, setSelectedKey] = useState('')
  const [finalOnly, setFinalOnly] = useState(true)
  useEffect(() => {
    window.desk.invoke('mode').then(setFinalOnly).catch(e => setError(e.message))
    return window.desk.on('mode', setFinalOnly)
  }, [])
  const moreRequest = useRef(0)
  const query = search.trim().toLocaleLowerCase()
  const codexReady = catalog.providers.some(entry => entry.id === 'codex' && entry.status === 'ready')
  const matchingProviders = catalog.providers.filter(entry => !provider || entry.id === provider)
  const currentSearch = searched?.query === query && searched.provider === provider && searched.revision === revision ? searched : null

  useEffect(() => {
    let active = true
    api.list().then(result => { if (active) setCatalog(result) }).catch(failure => {
      if (active) setError(ipcMessage(failure))
    }).finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [revision])

  useEffect(() => {
    if (!codexReady || busy || query || (provider && provider !== 'codex')) return
    let active = true
    let reading = false
    let lastRequest = 0
    async function poll() {
      if (reading || document.hidden || Date.now() - lastRequest < 2000) return
      reading = true
      lastRequest = Date.now()
      try {
        const result = await api.recent()
        if (active && result) setLatestCodex(previous => JSON.stringify(previous) === JSON.stringify(result) ? previous : result)
      } catch {
        // Keep the last successful page when a background refresh fails.
      } finally {
        reading = false
      }
    }
    const timer = setInterval(poll, 12000)
    window.addEventListener('focus', poll)
    document.addEventListener('visibilitychange', poll)
    return () => {
      active = false
      clearInterval(timer)
      window.removeEventListener('focus', poll)
      document.removeEventListener('visibilitychange', poll)
    }
  }, [codexReady, busy, provider, query, revision])

  useEffect(() => {
    if (!query || busy) return
    let active = true
    const ready = catalog.providers.filter(entry => entry.status === 'ready' && entry.cursor != null && (!provider || entry.id === provider))
    const timer = setTimeout(async () => {
      const results = await fetchPages(ready, query, true)
      if (active) setSearched({ query, provider, revision, results })
    }, 300)
    return () => { active = false; clearTimeout(timer) }
  }, [query, provider, revision, busy, catalog.providers])

  const projects = latestCodex?.projects || catalog.projects
  const sessions = useMemo(() => {
    const root = workspaceKey(scope)
    const inScope = value => {
      if (!value) return false
      const dir = workspaceKey(value)
      return dir === root || dir.startsWith(root === '/' ? '/' : root + '/')
    }
    const scopedProjects = new Set(projects.filter(p => p.roots.some(dir => workspaceKey(dir) === root)).map(p => p.id))
    return catalog.providers.flatMap(entry => {
      if (provider && entry.id !== provider) return []
      const found = currentSearch?.results.find(result => result.id === entry.id)?.sessions || []
      const newest = entry.id === 'codex' ? latestCodex : null
      const base = newest?.indexed ? entry.sessions.filter(s => s.archived) : entry.sessions
      return mergeSessions(mergeSessions(base, newest?.sessions || []), found).map(session => ({
        ...session, provider: entry.id, providerName: entry.name, key: entry.id + ':' + session.id
      }))
    }).filter(s => !scoped || scopedProjects.has(s.projectId) || inScope(s.workspace) || inScope(s.mainRoot))
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }, [catalog, latestCodex, currentSearch, provider, scope, scoped, projects])
  const groups = projectGroups(projects, sessions).flatMap(group => {
    if (!group.sessions.length) return []
    if (!query) return [group]
    if ([group.name, ...group.roots].some(text => text.toLocaleLowerCase().includes(query))) return [group]
    const matches = group.sessions.filter(session => [session.title, session.workspace].some(text => text.toLocaleLowerCase().includes(query)))
    return matches.length ? [{ ...group, sessions: matches }] : []
  })
  const namedGroups = groups.filter(group => group.named)
  const directoryGroups = groups.filter(group => !group.named)
  const shown = groups.flatMap(group => group.sessions)
  const selected = shown.find(session => session.key === selectedKey)
  const firstGroup = groups.find(group => group.named && group.sessions.length) || groups.find(group => group.sessions.length)
  const timeline = view === 'recent' ? groups.flatMap(g=>g.sessions.map(session=>({session,project:g.name})))
    .sort((a,b)=>(b.session.updatedAt || 0)-(a.session.updatedAt || 0)) : []
  const end = Math.max(visibleCount, selected ? timeline.findIndex(row=>row.session.key===selected.key)+1 : 0)
  const recent = shown.filter(session=>!session.archived).sort((a,b)=>b.updatedAt-a.updatedAt).slice(0,3)
  const paged = query ? currentSearch?.results || [] : matchingProviders
  const remaining = paged.filter(entry => entry.status === 'ready' && (entry.cursor != null || entry.retrySearch))
  const searching = !!query && !currentSearch
  const pageError = paged.find(entry => entry.pageError)?.pageError

  function invalidatePageRequest() {
    moreRequest.current++
    setMoreBusy(false)
  }

  function refresh() {
    invalidatePageRequest()
    setBusy(true)
    setError('')
    setLatestCodex(null)
    setSearched(null)
    setRevision(value => value + 1)
  }

  function chooseProvider(id) {
    if (id === provider) return
    invalidatePageRequest()
    setProvider(id)
  }

  async function loadMore() {
    const request = ++moreRequest.current
    setMoreBusy(true)
    const results = await fetchPages(remaining, query)
    if (request !== moreRequest.current) return
    // Search and browse keep independent cursors so clearing the search restores the loaded groups.
    const update = entries => entries.map(entry => results.find(result => result.id === entry.id) || entry)
    if (query) setSearched(previous => ({ ...previous, results: update(previous.results) }))
    else setCatalog(previous => ({ ...previous, providers: update(previous.providers) }))
    setMoreBusy(false)
  }

  function changeMode(value) {
    setFinalOnly(value)
    window.desk.invoke('mode', value).catch(e => { setFinalOnly(!value); setError(e.message) })
  }

  function selectSession(key) {
    setSelectedKey(key)
    const group = groups.find(entry => entry.sessions.some(session => session.key === key))
    if (group) setOpened(previous => ({ ...previous, [query ? `search:${group.id}` : group.id]: true }))
  }

  function renderGroup(group) {
    const id = query ? `search:${group.id}` : group.id
    const expanded = opened[id] ?? (group.sessions.includes(selected) || !!query || group.id === firstGroup?.id || (group.named && namedGroups.indexOf(group) < 3))
    return <SessionGroup key={id} group={group} expanded={expanded} selected={selected} selectSession={selectSession}
      toggle={() => setOpened(previous => ({ ...previous, [id]: !expanded }))}/>
  }

  return <section className="harness-history" aria-label="本机会话">
      <section className="session-list" aria-label="会话列表">
        <div className="session-list-heading">
          <div className="harness-heading"><h1><img alt="" src={brand} width="25" height="25"/>本机会话</h1><button className="harness-refresh" aria-label="刷新会话" title="刷新会话" onClick={refresh} disabled={busy}><RefreshCw size={16} className={busy ? 'spin' : ''}/></button></div>
          <label className="session-search"><Search size={15}/><input type="search" aria-label="搜索项目和会话" placeholder="搜索项目或会话" maxLength={300} value={search} onChange={event => { invalidatePageRequest(); setSearch(event.target.value) }}/></label>
          {scope && <div className="session-scope" role="group" aria-label="项目范围">
            <button aria-pressed={!scoped} onClick={() => setScoped(false)}>全部项目</button>
            <button title={scope} aria-pressed={scoped} onClick={() => setScoped(true)}><Folder size={13}/>{shortWorkspace(scope)}</button>
          </div>}
          {catalog.providers.length > 0 && <div className="harness-providers" role="group" aria-label="按 Harness 筛选">
            <button className="harness-provider" aria-pressed={!provider} onClick={() => chooseProvider('')}>全部</button>
            {catalog.providers.map(entry => <button key={entry.id} className="harness-provider" aria-label={entry.name} aria-pressed={provider === entry.id}
              onClick={() => chooseProvider(entry.id)} title={[entry.name, entry.version, entry.message].filter(Boolean).join(' · ')}>
              <AgentLogo id={entry.id} unavailable={entry.status !== 'ready'}/><span>{entry.name}</span>
              <span className="compact-name">{entry.id === 'claude' ? 'Claude' : entry.name}</span>
            </button>)}
          </div>}
          <div className="session-views" role="group" aria-label="会话视图">
            <button aria-pressed={view==='projects'} onClick={()=>changeView('projects')}><Folders size={14}/>按项目</button>
            <button aria-pressed={view==='recent'} onClick={()=>changeView('recent')}><Clock3 size={14}/>最近更新</button>
          </div>
        </div>
        <TimeContext.Provider value={now}>
        <div ref={scroll} className="session-list-scroll" aria-busy={busy || searching || moreBusy}>
          {error && <p className="session-empty error" role="alert">{error}</p>}
          {matchingProviders.filter(entry => entry.message && (provider || entry.status === 'error')).map(entry => <p className="session-empty error" key={entry.id} role="status">{entry.name} · {entry.message}</p>)}
          {view==='recent' && timeline.length>0 && <section className="session-recent" aria-label="最近更新的会话">
            {timeline.slice(0,end).map(({session,project})=><SessionRow key={session.key} session={session} project={project} selected={selected} selectSession={selectSession}/>)}
            {timeline.length>end && <button className="session-expand" onClick={()=>setVisibleCount(end+60)}>展开更多 · 还有 {timeline.length-end} 条</button>}
          </section>}
          {searching && <p className="session-empty" role="status">正在搜索会话…</p>}
          {!groups.length && !searching && <p className="session-empty" role="status">{busy ? '正在检测 Harness 并读取项目…' : query ? (remaining.length ? '当前范围暂无匹配。' : '没有匹配的项目或会话。') : '暂无会话。'}</p>}
          {view==='projects' && namedGroups.length > 0 && <section className="session-projects" aria-label="项目">{namedGroups.map(renderGroup)}</section>}
          {view==='projects' && directoryGroups.length > 0 && <details key={query ? 'search-directories' : 'directories'} className="session-directories" open={!!query || !namedGroups.length || directoryGroups.some(g=>g.sessions.includes(selected))}>
            <summary>其他工作目录 <small>{directoryGroups.length}</small></summary>
            {directoryGroups.map(renderGroup)}
          </details>}
          {pageError && <p className="session-empty error" role="alert">{pageError}</p>}
          {timeline.length <= end && remaining.length > 0 && !searching && <div className="session-load-more"><button className="secondary" disabled={busy || moreBusy} onClick={loadMore}>
            {moreBusy ? '正在读取…' : pageError ? '重试' : query ? '搜索更早的会话' : '加载更早会话'}</button></div>}
        </div>
        </TimeContext.Provider>
        {catalog.providers.length > 0 && <div className="session-list-footer" title={catalog.providers.map(entry => [entry.name, entry.version, entry.message].filter(Boolean).join(' ')).join('\n')}>
          <span>{query ? "匹配" : "当前范围"} {shown.length} 条</span><span>{catalog.providers.filter(entry => entry.version).map(entry => `${entry.id === 'claude' ? 'Claude' : entry.name} ${entry.version}`).join(' · ')}</span>
        </div>}
      </section>
      {selected ? <SessionReader key={`${selected.key}:${revision}`} session={selected} finalOnly={finalOnly} onModeChange={changeMode}/> : <div className="session-placeholder"><img src={brand} width="46" height="46" alt=""/><h2>阅读本地会话</h2><p>{recent.length ? '从最近的会话继续阅读，或在左侧搜索项目。' : '从左侧选择一个本地会话。'}</p>
        {recent.slice(0,3).map(session=><button key={session.key} onClick={()=>selectSession(session.key)}><AgentLogo id={session.provider} name={session.providerName}/><span>{session.title}</span></button>)}</div>}
  </section>
}
