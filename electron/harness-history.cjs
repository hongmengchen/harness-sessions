const { findHarness, listClaudeAgents } = require('./harness-cli.cjs')
const { codexAction, listCodexArchived, listCodexHistory, listCodexMore, listCodexRecent, readCodexItems, readCodexTurns, readCodexState } = require('./codex-history.cjs')
const { createProjectIndex, readDesktopProjects, claudeDesktopRelations, directoryKey, directoryProjects } = require('./harness-projects.cjs')
const { readJsonTail } = require('./harness-pagination.cjs')

const { createAntigravity } = require('./antigravity.cjs')
const { recentEvent, recentEvents: codexRecentEvents, active: hookActive } = require('./codex-hook.cjs')
const { recentEvents: claudeRecentEvents } = require('./claude-hook.cjs')
const { summarizeProviders } = require('./session-overview.cjs')
const { readIndex } = require('./codex-index.cjs')
const pageSize = 40
const names = { codex: 'Codex', claude: 'Claude Code', antigravity: 'Antigravity' }
const claudeFinalReasons = ['end_turn', 'stop_sequence', 'max_tokens', 'refusal']

function title(name, preview) {
  if (name?.trim()) return name.trim()
  const text = preview?.replace(/\s+/g, ' ').trim() || ''
  return text.length > 160 ? `${text.slice(0, 159)}…` : text || '未命名会话'
}

function codexSession(thread) {
  return {
    id: thread.id,
    ...(thread.attachedToThreadId && { parentId: thread.attachedToThreadId, relationKind:'side' }),
    title: title(thread.name, thread.preview),
    workspace: thread.cwd || '',
    ...(thread.hook && { hook: thread.hook }),
    ...(thread.mainRoot && { mainRoot: thread.mainRoot }),
    nativeProject: thread.projectId || null,
    ...(thread.sectionId && { sectionId: thread.sectionId, sectionPosition: thread.sectionPosition }),
    ...(thread.pinned && { pinned: true }),
    recordedBranch: thread.gitInfo?.branch || undefined,
    updatedAt: thread.updatedAt * 1000,
    ...((thread.createdMs || thread.createdAt) && {createdAt: thread.createdMs || thread.createdAt*1000}),
    archived: thread.archived
  }
}

function claudeSession(session) {
  return {
    id: session.sessionId,
    title: title(session.customTitle || session.summary, session.firstPrompt),
    workspace: session.cwd || '',
    recordedBranch: session.gitBranch || undefined,
    ...(session.archived && {archived:true}),
    updatedAt: session.lastModified
  }
}

function details(value) {
  return JSON.stringify(value, function (key, current) {
    // Attached media can contain large base64 payloads. Display their presence without loading them.
    if (key === 'data' && ['base64', 'image', 'audio'].includes(this.type)) return '[附件数据]'
    return current
  }, 2)
}

function contentBlocks(content) {
  if (typeof content === 'string') return [{ text: content }]
  if (!Array.isArray(content)) return []
  return content.flatMap(block => {
    if (!block || typeof block !== 'object') return []
    switch (block.type) {
      case 'text': return [{ text: block.text }]
      case 'image':
      case 'localImage':
      case 'document':
      case 'audio': return [{ text: '［附件］' }]
      case 'skill':
      case 'mention': return [{ text: block.name }]
      case 'thinking': return [{ label: '思考摘要', text: block.thinking }]
      case 'redacted_thinking': return []
      case 'tool_use': return [{ label: block.name || '工具调用', text: details(block.input) }]
      case 'tool_result': return [{ label: block.is_error ? '工具错误' : '工具结果', text: typeof block.content === 'string' ? block.content : details(block.content) }]
      default: return [{ label: block.type || '记录', text: details(block) }]
    }
  })
}

function codexMessage(item) {
  switch (item.type) {
    case 'userMessage': return { role: 'user', blocks: contentBlocks(item.content) }
    case 'agentMessage':
      return item.phase && item.phase !== 'final_answer'
        ? { role: 'activity', blocks: [{ text: item.text }] }
        : { role: 'assistant', blocks: [{ text: item.text }] }
    case 'plan': return { role: 'activity', blocks: [{ label: '计划', text: item.text }] }
    case 'reasoning': return { role: 'activity', blocks: [{ label: '推理摘要', text: item.summary?.join('\n\n') }] }
    case 'commandExecution': return { role: 'activity', blocks: [{ label: '命令', text: [item.command, item.aggregatedOutput].filter(Boolean).join('\n\n') }] }
    case 'fileChange': return { role: 'activity', blocks: (item.changes || []).map(change => ({
      label: change.path || '文件变更', text: change.diff, kind: 'diff'
    })) }
    default: {
      const { id, type, ...fields } = item
      return { role: 'activity', blocks: [{ label: item.tool || type, text: details(fields) }] }
    }
  }
}

function claudeMessages(entry) {
  const message = entry.message
  if (entry.type === 'system') return [{ role: 'activity', blocks: [{ label: '系统记录', text: details(message) }] }]
  const blocks = contentBlocks(message?.content ?? message)
  if (entry.parent_tool_use_id || entry.parent_agent_id || (entry.type === 'assistant' && message?.stop_reason && !claudeFinalReasons.includes(message.stop_reason))) {
    return [{ role: 'activity', blocks }]
  }
  const result = []
  for (const block of blocks) {
    const role = block.label ? 'activity' : entry.type
    if (result.at(-1)?.role === role) result.at(-1).blocks.push(block)
    else result.push({ role, blocks: [block] })
  }
  return result
}

function userBlocks(content) {
  const generatedTags = /^[\t ]*<(system-reminder|environment_context|task-notification|local-command-(?:caveat|stdout|stderr))\b[^>]*>[\s\S]*?<\/\1>[\t ]*(?=\r?$)/gim
  const isContinuation = /^\s*This session is being continued from a previous conversation that ran out of context\./i
  return contentBlocks(content).filter(block => !block.label && !!block.text && !isContinuation.test(block.text))
    .map(block => ({ text: block.text.replace(generatedTags, '').trim() }))
    .filter(block => block.text)
}

function finalCodexMessages(turn) {
  const items = turn.items.filter(Boolean)
  const hasFinal = items.some(item => item.type === 'agentMessage' && item.phase === 'final_answer')
  // Older Codex transcripts can lack a phase. Require a completed turn ending with an answer.
  const last = items.at(-1)
  const fallback = !hasFinal && turn.status === 'completed' && last?.type === 'agentMessage' && !last.phase ? last : null
  return items.flatMap(item => {
    if (item.type === 'userMessage') {
      const blocks = userBlocks(item.content)
      return blocks.length ? [{ role: 'user', blocks }] : []
    }
    return item.type === 'agentMessage' && (item.phase === 'final_answer' || item === fallback) ? [codexMessage(item)] : []
  })
}

function finalClaudeMessage(entry) {
  if (entry.parent_tool_use_id || entry.parent_agent_id) return null
  const message = entry.message
  if (entry.type !== 'user' && !(entry.type === 'assistant' && claudeFinalReasons.includes(message?.stop_reason))) return null
  const content = message?.content ?? message
  const blocks = entry.type === 'user' ? userBlocks(content) : contentBlocks(content).filter(block => !block.label && !!block.text)
  return blocks.length ? { role: entry.type, blocks } : null
}

function claudeActivity(entry) {
  if (!entry) return { live: 'unknown', process: null }
  const { kind, pid, state, status, waitingFor } = entry
  const live = ({ busy: 'working', waiting: 'waiting', idle: 'idle' })[status] ||
    ({ blocked: 'waiting', done: 'done', failed: 'failed', stopped: 'stopped', working: 'working' })[state] || 'unknown'
  return { live, process: { kind, alive: Number.isSafeInteger(pid) && pid > 0, waitingFor, state } }
}

async function readWorktree(git, directory) {
  if (!git || !directory) return null
  try {
    const output = await git(directory, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir'])
    const [root, gitDir, commonDir] = output.split(/\r?\n/)
    if (!root || !gitDir || !commonDir) return null
    const head = await git(directory, ['symbolic-ref', '--quiet', 'HEAD']).catch(() => '')
    const branch = head.startsWith('refs/heads/') ? head.slice('refs/heads/'.length) : ''
    const commit = branch ? undefined : await git(directory, ['rev-parse', '--verify', 'HEAD']).catch(() => '')
    return { root, branch, ...(commit && { commit }), linked: directoryKey(gitDir) !== directoryKey(commonDir) }
  } catch {
    return null
  }
}

// Resolve only SDK-listed IDs inside the configured Claude data directory.
// Do not guess a project folder from a lossy encoding of its working directory.
async function claudeTranscript(id, home) {
  if (!/^[a-z0-9_-]+$/i.test(id)) throw Error('无法识别 Claude 会话。')
  const fs = require('node:fs/promises')
  const path = require('node:path')
  const root = path.join(home || process.env.CLAUDE_CONFIG_DIR || path.join(require('node:os').homedir(),'.claude'),'projects')
  for(const entry of await fs.readdir(root,{withFileTypes:true}).catch(()=>[])) {
    if(!entry.isDirectory())continue
    const file=path.join(root,entry.name,id+'.jsonl')
    if((await fs.lstat(file).catch(()=>null))?.isFile())return file
  }
  throw Error('未找到该会话的本地 Claude Code 日志。')
}

function claudeRow(row,finalOnly) {
  if (row.isSidechain || row.isMeta || !['user','assistant','system'].includes(row.type)) return
  if (row.type==='system' && !row.message && row.content) row={...row,message:row.content}
  const messages=finalOnly?[finalClaudeMessage(row)].filter(Boolean):claudeMessages(row)
  return messages.map((message,i)=>row.uuid?{...message,sourceId:row.uuid+':'+i}:message)
}

// A side chat may include the parent transcript before Codex's boundary marker.
function sideItems(items) {
  const boundary = items.findIndex(item => item?.type === 'userMessage' &&
    Array.isArray(item.content) && item.content.some(part => typeof part?.text === 'string' && part.text.trimStart().startsWith('Side conversation boundary.')))
  return boundary < 0 ? { items, boundary: false } : { items: items.slice(boundary + 1), boundary: true }
}

function validCodexCursor(cursor) {
  return cursor !== null && typeof cursor === 'object' && ['active', 'archived'].every(key => {
    const value = cursor[key]
    return value === null || value === false || (typeof value === 'string' && value.length > 0 && value.length <= 4096)
  })
}

function createHarnessHistory({ detect = findHarness, listCodex = listCodexHistory, eventsDir,
  codexDir = eventsDir && require('node:path').join(eventsDir,'codex-events'),
  claudeDir = eventsDir && require('node:path').join(eventsDir,'claude-events'),
  signal = id => recentEvent(id,codexDir), codexSignals = () => codexRecentEvents(codexDir), claudeSignals = () => claudeRecentEvents(claudeDir),
  changeCodex = (file,id,action,revision,archived) => codexAction(file,id,action,revision,archived,codexDir),
  archivedCodex = listCodexArchived, moreCodex = listCodexMore, recentCodex = listCodexRecent, readCodex = readCodexItems,
  readTurns = readCodexTurns, codexState = readCodexState, claudeAgents = listClaudeAgents,
  desktopProjects = readDesktopProjects, claudeRelations = claudeDesktopRelations, claudeHome, git, antigravity = createAntigravity(),
  codexIndex = listCodex === listCodexHistory ? scope => readIndex(undefined,codexDir,scope) : null, loadClaude = () => import('@anthropic-ai/claude-agent-sdk') } = {}) {
  const catalogs = new Map()
  const worktrees = new Map()
  let nativeProjects = []
  let index = createProjectIndex()
  let refresh
  let polling
  const versions = new Map()
  const inspections = new Map()
  async function detectCached(id) {
    const cached = versions.get(id)
    if (cached && cached.expires > Date.now()) return cached.cli
    const cli = await detect(id)
    if (cli.version) versions.set(id, { cli, expires: Date.now() + 60000 })
    return cli
  }

  function remember(provider, sessions) {
    const known = catalogs.get(provider).sessions
    return sessions.map(session => {
      known.set(session.id, session)
      return provider==='codex' ? index.decorate(session) : session
    }).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  function list() {
    if (refresh) return refresh
    const loads = Object.entries(names).map(async ([id, name]) => {
      let cli = {}
      try {
        if (id === 'antigravity') {
          const data = await antigravity.list()
          if (!data.available) return { id, name, status: 'unavailable', message: '未找到本地会话索引或记录。', sessions: [] }
          catalogs.set(id, { cli, sessions: new Map(), complete: true })
          return { id, name, status: 'ready', sessions: data.sessions, projects:data.projects || [], cursor: null }
        }
        cli = await detectCached(id)
        if (id==='claude') {
          const sdk=await loadClaude()
          const entries=await sdk.listSessions({offset:0})
          if (!cli.version && !entries.length) return {id,name,status:'unavailable',message:cli.error,sessions:[]}
          const relations=await claudeRelations(entries.map(entry=>entry.sessionId)).catch(()=>new Map())
          const page=directoryProjects(id,entries.map(entry=>({...claudeSession(entry),...relations.get(entry.sessionId)})))
          catalogs.set(id,{cli,sessions:new Map(),complete:true})
          return {id,name,status:'ready',version:cli.version,...page,cursor:null}
        }
        const local=await codexIndex?.('active').catch(()=>null)
        if(!local && !cli.version)return {id,name,status:'unavailable',message:cli.error,sessions:[]}
        const codex=local || await listCodex(cli.file)
        const saved = [...(catalogs.get(id)?.sessions || [])].filter(([, session]) => session.archived)
        catalogs.set(id,{cli,sessions:new Map(saved),indexed:codex.indexed})
        return {id,name,status:'ready',version:cli.version,indexed:codex.indexed,projects:codex.projects,sections:codex.sections,
          sessions:codex.threads.map(codexSession),cursor:cli.version ? codex.cursor : null}
      } catch {
        return { id, name, status: 'error', version: cli.version, message: '无法读取会话。请刷新重试。', sessions: [] }
      }
    })
    const desktop = desktopProjects()
    refresh = Promise.all(loads).then(async providers => {
      nativeProjects = providers.find(provider => provider.id === 'codex')?.projects || []
      index = createProjectIndex(nativeProjects, await desktop, providers.find(p => p.id === 'codex')?.sections)
      const sources=providers.map(provider=>{
        const sessions=provider.status==='ready' ? remember(provider.id,provider.sessions) : []
        const projects=provider.id==='codex' ? index.ordered(sessions) : provider.projects || []
        if(provider.status==='ready')catalogs.get(provider.id).projects=projects
        return {...provider,projects,sessions}
      })
      return {projects:sources.flatMap(p=>p.projects),providers:sources}
    }).finally(() => { refresh = null })
    return refresh
  }

  // Load the separate archive only on demand. Leave active sessions available
  // to other windows sharing this worker.
  async function archived(providers) {
    return Promise.all(providers.filter(p => p.id !== 'antigravity').map(async p => {
      if (p.status !== 'ready') return p
      if (p.id === 'claude') return { ...p, sessions: p.sessions.filter(s => s.archived) }
      const catalog = catalogs.get('codex')
      try {
        if (!catalog.cli.file) throw Error()
        const threads = await archivedCodex(catalog.cli.file)
        const local = catalog.indexed ? await codexIndex('archived').catch(() => null) : null
        const combined = new Map([...threads, ...(local?.archivedAttached || [])].map(t => [t.id,t]))
        const sessions = remember('codex', [...combined.values()].map(t => codexSession({ ...t, archived: true })))
        return { ...p, sessions, cursor: null }
      } catch {
        return { ...p, sessions: [], cursor: null, status: 'error', message: '无法读取 Codex 归档，请检查本机 Codex CLI。' }
      }
    }))
  }

  function recent() {
    const catalog = catalogs.get('codex')
    if (!catalog) return null
    if (polling) return polling
    const load = catalog.indexed ? codexIndex('active') : recentCodex(catalog.cli.file)
    polling = Promise.all([load, desktopProjects()]).then(([page, desktop]) => {
      if (catalog !== catalogs.get('codex')) return null
      if (page.projects) nativeProjects = page.projects
      index = createProjectIndex(nativeProjects, desktop, page.sections)
      const sessions=remember('codex',(page.threads || page.sessions).map(codexSession))
      catalog.projects=index.ordered(sessions)
      return {projects:catalog.projects,indexed:page.indexed,sessions}
    }).finally(() => { polling = null })
    return polling
  }

  async function more(provider, cursor, search = '') {
    const catalog = catalogs.get(provider)
    if (!catalog) throw new Error('Harness 暂不可用。请刷新重试。')
    if (typeof search !== 'string' || search.length > 1000 || (cursor !== null && (provider === 'codex'
      ? !validCodexCursor(cursor) : !Number.isSafeInteger(cursor) || cursor < 0))) {
      throw new Error('无法识别会话查询。')
    }
    if (catalog.complete) {
      const query = search.trim().toLowerCase()
      const names=new Map(catalog.projects.map(p=>[p.id,p.name]))
      const results = [...catalog.sessions.values()].slice(cursor||0).filter(s => [s.title, s.workspace, ...(s.roots || []), names.get(s.projectId)].some(t => t?.toLowerCase().includes(query)))
      return { sessions: remember(provider, results), cursor: null }
    }
    if (catalog.indexed && cursor === null) cursor = { active: false, archived: null }
    const query = search.trim().toLocaleLowerCase()
    const normalize = codexSession
    const projectNames = new Map(index.projects.map(project => [project.id, project.name]))
    const match = query ? raw => {
      const session = normalize(raw)
      const project = projectNames.get(index.projectFor(provider, session)) || ''
      return [session.title, session.workspace, project].some(text => text.toLocaleLowerCase().includes(query))
    } : undefined
    const page = await moreCodex(catalog.cli.file, cursor, match)
    return { ...page, sessions: remember(provider, page.sessions.map(normalize)) }
  }

  function lookup(provider, id) {
    const catalog = catalogs.get(provider)
    const session = catalog?.sessions.get(id)
    if (!session) throw new Error('找不到该会话。请刷新列表。')
    return { catalog, session }
  }

  async function read(provider, id, cursor = null, finalOnly = false, latest = false) {
    const { catalog, session } = lookup(provider, id)
    const numeric = Number.isSafeInteger(cursor) && cursor >= 0
    if (cursor !== null && !numeric && !(provider === 'codex' && typeof cursor === 'string' && cursor.length <= 4096)) {
      throw new Error('无法识别会话页码。')
    }
    if (provider === 'antigravity') return antigravity.read(id, cursor, finalOnly, latest)
    if (provider === 'codex') {
      if (!catalog.cli.file && !catalog.cli.version) throw Error('已读取项目索引，请安装 Codex CLI 以查看正文。')
      if (finalOnly) {
        const page = await readTurns(catalog.cli.file, id, cursor, latest ? 5 : 10, 'full', latest)
        let boundary = false
        const turns = session.parentId ? page.turns.map(turn => {
          const result = sideItems(turn.items); if (result.boundary) boundary = true
          return { ...turn, items: result.items, boundary: result.boundary }
        }) : page.turns
        const start = boundary ? turns.findIndex(turn => turn.boundary) : 0
        return { messages: turns.slice(start).flatMap(turn=>finalCodexMessages(turn).map((m,i)=>turn.id?{...m,sourceId:turn.id+':'+i}:m)), cursor: boundary ? null : page.cursor ?? null }
      }
      const page = await readCodex(catalog.cli.file, id, cursor, pageSize,latest)
      const result = session.parentId ? sideItems(page.items) : {items:page.items,boundary:false}
      return { messages: result.items.filter(Boolean).map(item=>item.id?{...codexMessage(item),sourceId:item.id}:codexMessage(item)), cursor: result.boundary ? null : page.cursor ?? null }
    }

    if(latest) {
      const file=await claudeTranscript(id,claudeHome)
      return readJsonTail(file,cursor,row=>claudeRow(row,finalOnly),finalOnly?20:pageSize)
    }
    const sdk = await loadClaude()
    const dir = session.workspace || undefined
    if (cursor === null && !await sdk.getSessionInfo(id, { dir })) throw new Error('Claude Code 会话已不存在。请刷新列表。')
    let offset = cursor ?? 0
    if (finalOnly) {
      const batch = 160
      const messages = []
      // Raw offsets count tool records too. Cross empty batches without skipping visible messages.
      for (let i = 0; i < 6; i++) {
        const page = await sdk.getSessionMessages(id, { dir, offset, limit: batch + 1, includeSystemMessages: true })
        messages.push(...page.slice(0, batch).map(finalClaudeMessage).filter(Boolean))
        if (page.length <= batch) return { messages, cursor: null }
        offset += batch
        if (messages.length >= 20) break
      }
      return { messages, cursor: offset }
    }
    const page = await sdk.getSessionMessages(id, { dir, offset, limit: pageSize + 1, includeSystemMessages: true })
    return {
      messages: page.slice(0, pageSize).flatMap(claudeMessages),
      cursor: page.length > pageSize ? offset + pageSize : null
    }
  }

  async function inspect(provider, id) {
    const { catalog, session } = lookup(provider, id)
    let directory = session.workspace
    let recordedBranch = session.recordedBranch
    let activity = { live: 'unknown', process: null }
    let revision = null
    let turn = null
    if (provider === 'codex') {
      const hook = await signal(id)
      const stamp = [session.updatedAt, hook?.live].join(':')
      let cached = inspections.get(id)
      if (!catalog.indexed || !cached || cached.stamp !== stamp || cached.expires < Date.now()) {
        cached = { stamp, expires: Date.now() + 30000, value: codexState(catalog.cli.file, id).catch(() => null) }
        if (inspections.size >= 32) inspections.delete(inspections.keys().next().value)
        inspections.set(id, cached)
      }
      const observed = await cached.value
      if (observed) {
        directory = observed.cwd || directory
        recordedBranch = observed.recordedBranch || recordedBranch
        const status = observed.status?.type
        const waiting = observed.status?.activeFlags?.some(flag => flag === 'waitingOnApproval' || flag === 'waitingOnUserInput')
        activity = { live: status === 'active' ? (waiting ? 'waiting' : 'working') : status === 'idle' ? 'idle' : status === 'systemError' ? 'failed' : 'unknown', process: null }
        turn = observed.turn
        revision = observed.revision
      }
      if (hook && !['waiting','working','failed'].includes(activity.live)) activity.live = hook.live
    } else if (provider === 'antigravity') {
      revision = await antigravity.revision(id)
    } else {
      const [agents, info] = await Promise.all([
        catalog.cli.file ? claudeAgents(catalog.cli.file).catch(() => []) : [],
        loadClaude().then(sdk => sdk.getSessionInfo(id, { dir: session.workspace || undefined })).catch(() => null)
      ])
      const agent = agents.find(entry => entry.sessionId === id)
      directory = agent?.cwd || directory
      activity = claudeActivity(agent)
      turn = ({ done: 'completed', failed: 'failed', stopped: 'stopped' })[agent?.state] || null
      if (info) {
        recordedBranch = info.gitBranch || recordedBranch
        revision = `${info.fileSize ?? ''}:${info.lastModified}`
      }
    }
    if (!directory) return { ...activity, turn, revision, recordedBranch, worktree: null }
    let cached = worktrees.get(directory)
    if (!cached || cached.expires < Date.now()) {
      cached = { expires: Date.now() + 30000, value: readWorktree(git, directory) }
      if (worktrees.size >= 200) worktrees.delete(worktrees.keys().next().value)
      worktrees.set(directory, cached)
    }
    return { ...activity, turn, revision, recordedBranch, worktree: await cached.value }
  }

  async function associations() {
    const {providers}=await list()
    const history=await archived(providers)
    const errors=[...providers,...history].filter(p=>p.status==='error').map(p=>p.name)
    const rows=new Map()
    for(const p of [...providers,...history]) for(const s of p.sessions || []){
      const key=p.id+':'+s.id
      rows.set(key,{key,provider:p.id,id:s.id,title:s.title,workspace:s.workspace,roots:s.roots,
        recordedBranch:s.recordedBranch,archived:!!s.archived,updatedAt:s.updatedAt,pinned:!!s.pinned,live:s.hook?.live})
    }
    return {rows:[...rows.values()],errors:[...new Set(errors)]}
  }

  async function overview() {
    const {providers}=await list()
    const claude=catalogs.get('claude')
    const [codexEvents,claudeEvents,agents]=await Promise.all([
      codexSignals().catch(()=>new Map()),claudeSignals().catch(()=>new Map()),
      claude?.cli?.file?claudeAgents(claude.cli.file).catch(()=>[]):[]
    ])
    const now=Date.now()
    return {checkedAt:now,providers:summarizeProviders(providers,{
      codexEvents,claudeEvents,claudeAgents:agents.map(agent=>({id:agent.sessionId,live:claudeActivity(agent).live}))
    },now)}
  }

  async function change(native, provider, id, action, updatedAt) {
    const { catalog, session } = lookup(provider, id)
    const archived = !!session.archived
    const allowed = archived ? ['unarchive', 'delete','check'] : ['archive','check']
    if (!['claude', 'codex'].includes(provider) || !allowed.includes(action) ||
        typeof id !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id) ||
        !Number.isFinite(updatedAt) || session.updatedAt !== updatedAt) {
      throw Error('该操作不可用或会话已变化，请刷新列表。')
    }
    if (!catalog.cli.file && provider === 'codex') throw Error('请先安装 Codex CLI。')
    const sdk = provider === 'claude' ? await loadClaude() : null
    const options = { dir: session.workspace }
    async function check() {
      if (provider === 'codex') {
        if (hookActive((await signal(id))?.live)) throw Error('会话可能仍在运行，请先结束任务。')
        return changeCodex(catalog.cli.file, id, 'check', null, archived)
      }
      if (!options.dir) throw Error('无法核实 Claude 项目目录。')
      const info = await sdk.getSessionInfo(id, options)
      if (info?.sessionId !== id || directoryKey(info.cwd) !== directoryKey(options.dir) ||
          !!info.archived !== archived || info.lastModified !== updatedAt) {
        throw Error('会话位置、内容或归档状态已变化，请刷新列表。')
      }
      if (catalog.cli.file) {
        const agents = await claudeAgents(catalog.cli.file).catch(() => { throw Error('无法核实 Claude 运行状态，已停止操作。') })
        if (agents.some(a => a.sessionId === id && (a.pid || ['working','waiting'].includes(claudeActivity(a).live)))) {
          throw Error('请先关闭正在使用该会话的 Claude Code 进程。')
        }
      } else if (action === 'delete' || action === 'check') throw Error('无法核实 Claude 运行状态，已阻止永久删除。')
      return JSON.stringify([info.fileSize, info.customTitle, info.lastModified])
    }
    const revision = await check()
    if(action==='check') return revision
    const label = { archive:'归档', unarchive:'恢复', delete:'永久删除' }[action]
    const clean = s => String(s || '未知').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, 240)
    const target = [names[provider], id, clean(session.title), clean(session.workspace)].join('\n')
    const note = action === 'delete' ? '会话和关联子会话记录将被永久删除，无法撤销。独立保存的笔记、摘录和附件会保留。' :
      action === 'unarchive' ? '会话将返回正常列表。' :
      provider === 'codex' ? '可在已归档中恢复此会话。Codex 也可能归档子会话，恢复主会话不保证恢复所有子会话。' :
      '保留会话内容，可在已归档中恢复。'
    const confirm = async (message, button) => {
      const result = await native('confirm', {
        type: action === 'delete' ? 'warning' : 'question', title: 'Harness Sessions',
        message, detail: target + '\n\n' + note, buttons: ['取消', button], defaultId: 0, cancelId: 0, noLink: true
      })
      return result?.response === 1
    }
    if (!await confirm(label + '这条会话？', action === 'delete' ? '继续核对' : label)) return false
    if (action === 'delete' && !await confirm('最后确认，删除后无法恢复', '永久删除')) return false
    const current = catalogs.get(provider)?.sessions.get(id)
    if (!current || !!current.archived !== archived || current.updatedAt !== updatedAt ||
        current.workspace !== session.workspace || current.title !== session.title) throw Error('列表已刷新，请重新核对。')
    if (!sdk && hookActive((await signal(id))?.live)) throw Error('确认期间会话已恢复活动，请先结束任务。')
    if (sdk && revision !== await check()) throw Error('确认期间会话已变化，请刷新后重试。')
    try {
      if (sdk) await sdk[action + 'Session'](id, options)
      else await changeCodex(catalog.cli.file, id, action, revision, archived)
    } catch (e) {
      if(e.code==='CODEX_VALIDATION')throw e
      throw Error('官方接口未确认操作成功。请刷新并在原应用核对状态，切勿重复操作。')
    }
    catalogs.get(provider)?.sessions.delete(id)
    inspections.delete(id)
    return true
  }

  return { list, archived, recent, more, read, inspect, change, associations, overview }
}

module.exports = { createHarnessHistory }
