const { readFile, readdir, stat } = require('node:fs/promises')
const { homedir } = require('node:os')
const path = require('node:path')

function directoryKey(directory) {
  if (typeof directory !== 'string' || !directory) return ''
  if (/^([a-z]:[\\/]|\\\\)/i.test(directory)) {
    directory = directory.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '').replaceAll('\\', '/').toLowerCase()
  }
  return directory.replace(/\/+$/, '') || '/'
}

async function readDesktopProjects(home = path.resolve(process.env.CODEX_HOME || path.join(homedir(), '.codex'))) {
  try {
    const state = JSON.parse(await readFile(path.join(home, '.codex-global-state.json'), 'utf8'))
    const maps = state['app-server-project-id-by-legacy-project-id-by-host'] || {}
    const mapping = Object.entries(maps).find(([host]) => host.startsWith('local:') && directoryKey(host.slice(6)) === directoryKey(home))?.[1]
    const owner = state['electron-renderer-content-owner']
    const sidebar = state['electron-owner-atoms:' + owner] || state['electron-persisted-atom-state'] || {}
    const preferences = sidebar['flat-project-sidebar-preferences-v1'] || {}
    const saved = sidebar['unified-sidebar-project-order-v1']
    const order = Array.isArray(saved) ? saved.map(id=>String(id).replace(/^codex:project:/,'')).filter(id=>state['local-projects']?.[id]) : []
    return {
      preferences, pins: sidebar['app-server-pinned-thread-order-v1'] ?? state['pinned-thread-ids'],
      pinnedProjects: state['pinned-project-ids'], threadOrders: state['sidebar-project-thread-orders'],
      projects: state['local-projects'], order: order.length ? order : state['project-order'], mapping,
      assignments: state['thread-project-assignments'], projectless: state['projectless-thread-ids']
    }
  } catch {
    return {}
  }
}

// Desktop uses private metadata. Link only unambiguous records within one account and organization.
async function claudeDesktopRelations(ids, roots) {
  const known = new Set(ids), relations = new Map(), conflicts = new Set()
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
  const list = async dir => readdir(dir,{withFileTypes:true}).catch(()=>[])
  if (!roots) {
    const home=homedir(), data=process.env.LOCALAPPDATA
    roots = [process.platform==='win32' ? path.join(process.env.APPDATA||path.join(home,'AppData','Roaming'),'Claude','claude-code-sessions') :
      path.join(home,process.platform==='darwin'?'Library/Application Support/Claude':'.config/Claude','claude-code-sessions')]
    if(data) for(const entry of await list(path.join(data,'Claude-Data')))
      if(entry.isDirectory() && /^claude_[a-z0-9]+$/i.test(entry.name)) roots.push(path.join(data,'Claude-Data',entry.name,'claude-code-sessions'))
  }
  for(const root of roots) for(const account of await list(root)) {
    if(!account.isDirectory())continue
    for(const org of await list(path.join(root,account.name))) {
      if(!org.isDirectory())continue
      const folder=path.join(root,account.name,org.name), byNative=new Map(), byCli=new Map(), rows=[]
      for(const entry of (await list(folder)).slice(0,10000)) {
        if(!entry.isFile() || !/^(?:local_)?[a-f0-9-]{36}\.json$/i.test(entry.name))continue
        try {
          const file=path.join(folder,entry.name), info=await stat(file)
          if(info.size>1024*1024)continue
          const row=JSON.parse(await readFile(file,'utf8'))
          if(!uuid.test(row.cliSessionId||'') || !known.has(row.cliSessionId))continue
          const native=entry.name.slice(0,-5)
          rows.push({native,cli:row.cliSessionId,from:row.spawnedFrom,fork:row.forkedFromSessionId,detached:row.lineageDetached})
          byNative.set(native,byNative.has(native)?null:row.cliSessionId)
          byCli.set(row.cliSessionId,byCli.has(row.cliSessionId)?null:row.cliSessionId)
        } catch { /* Ignore partial or inaccessible metadata. */ }
      }
      for(const row of rows) {
        if(row.detached===true)continue
        const native=typeof row.from?.sessionId==='string'?row.from.sessionId:row.fork
        if(typeof native!=='string')continue
        const parent=byNative.get(native)||byCli.get(native)
        if(!parent||parent===row.cli)continue
        const value={parentId:parent,relationKind:row.from?.btw===true?'side':'child'}
        const previous=relations.get(row.cli)
        if(previous && (previous.parentId!==parent || previous.relationKind!==value.relationKind)) conflicts.add(row.cli)
        else relations.set(row.cli,value)
      }
    }
  }
  for(const id of conflicts)relations.delete(id)
  return relations
}

function createProjectIndex(native = [], desktop = {}, sections = []) {
  const projects = new Map()
  const aliases = new Map()
  const add = (id, name, roots) => {
    if (typeof name !== 'string' || !name.trim()) return
    const paths = (Array.isArray(roots) ? roots : []).filter(root => typeof root === 'string' && root.length > 0)
    projects.set(id, { id, name: name.trim(), roots: paths })
  }
  for (const project of native) add(`codex:${project.id}`, project.name, project.roots?.map(root => root.path))
  const legacy = desktop.projects || {}
  const order = Array.isArray(desktop.order) ? desktop.order : []
  const projectless = new Set(Array.isArray(desktop.projectless) ? desktop.projectless : [])
  for (const id of new Set([...order, ...Object.keys(legacy)])) {
    const project = legacy[id]
    if (!project) continue
    const mapped = desktop.mapping?.[id]
    const matching = projects.get(`codex:${mapped}`) || [...projects.values()].find(candidate => (
      candidate.name === project.name && candidate.roots.some(root => Array.isArray(project.rootPaths) && project.rootPaths.some(other => directoryKey(other) === directoryKey(root)))
    ))
    const key = matching?.id || `desktop:${id}`
    if (!matching) add(key, project.name, project.rootPaths)
    if (projects.has(key)) aliases.set(id, key)
  }
  const roots = [...projects].flatMap(([id, project]) => project.roots.map(root => ({ id, root: directoryKey(root) })))
    .sort((a, b) => b.root.length - a.root.length)

  function projectFor(provider, session) {
    if (provider !== 'codex') return null
    const nativeId = `codex:${session.nativeProject}`
    if (projects.has(nativeId)) return nativeId
    if (projectless.has(session.id)) return 'unassigned'
    const assigned = aliases.get(desktop.assignments?.[session.id]?.projectId)
    if (assigned) return assigned
    const directory = directoryKey(session.mainRoot || session.workspace)
    const matching = roots.find(({ root }) => directory === root || directory.startsWith(root === '/' ? '/' : root + '/'))
    return matching?.id || null
  }

  const sectionGroups = new Map(sections.filter(s => s.name).map(s => [
    s.id, { id: 'codex:section:' + s.id, name: s.name, roots: [] }
  ]))
  const prefs = desktop.preferences || {}
  const pins = ranks(desktop.pins)
  const chatSort = prefs.chatSortMode
  const projectSort = prefs.projectSortMode
  const manual = ids => ranks((Array.isArray(ids) ? ids : []).map(id=>aliases.get(id) || 'codex:'+id))
  const threadOrders = new Map(Object.entries(desktop.threadOrders || {}).map(([id,value])=>[
    aliases.get(id) || 'codex:'+id, ranks(value?.threadIds)
  ]))
  function decorate(session) {
    const projectId = projectFor('codex',session)
    const pin = pins.get(session.id) ?? (session.pinned ? pins.size : undefined)
    const section = sectionGroups.get(session.sectionId)
    const order = threadOrders.get(projectId)?.get(session.id)
    return { ...session,projectId,
      ...(section && { groupId: section.id }),
      ...(pin !== undefined && {pin}),
      ...(chatSort === 'created_at' && session.createdAt && {sortStamp:session.createdAt}),
      ...((!chatSort || chatSort==='manual' || chatSort==='custom') && order!==undefined && {position:order}) }
  }
  function ordered(sessions) {
    const sorted = orderProjects([...projects.values()], sessions, projectSort, manual(desktop.pinnedProjects), manual(order))
    return [...sectionGroups.values()].filter(g => sessions.some(s => s.groupId === g.id && s.pin == null)).concat(sorted)
  }
  return { projects: [...projects.values()], projectFor, decorate, ordered }
}

function ranks(ids) {
  return new Map((Array.isArray(ids) ? ids : []).map((id,i)=>[id,i]))
}

function orderProjects(projects, sessions, sort, pins = new Map(), order = new Map()) {
  const last = new Map()
  for (const s of sessions) last.set(s.projectId, Math.max(last.get(s.projectId)||0, s.updatedAt||0))
  const rank = (m,id) => m.get(id) ?? Number.MAX_SAFE_INTEGER
  return [...projects].sort((a,b)=>{
    const pinned = rank(pins,a.id)-rank(pins,b.id)
    if (pinned) return pinned
    if (['updated_at','last_updated'].includes(sort)) return (last.get(b.id)||0)-(last.get(a.id)||0)
    if (['alphabetical','name'].includes(sort)) return a.name.localeCompare(b.name)
    return rank(order,a.id)-rank(order,b.id)
  })
}

// Only group Claude sessions with the exact cwd returned by its own SDK.
// A nested Claude project must not inherit the name of a Codex workspace.
function directoryProjects(provider,sessions,configured=[]) {
  const projects = new Map(configured.map(p=>[p.id,p]))
  const byRoot = new Map()
  for(const p of configured) for(const root of p.roots) byRoot.set(directoryKey(root),p.id)
  const rows = sessions.map(session=>{
    const key=directoryKey(session.workspace)
    const native=session.nativeProject && provider+':'+session.nativeProject
    const projectId = session.supplemental ? provider + ':extra' :
      (projects.has(native) && native) || byRoot.get(key) || native || provider + ':dir:' + key
    if(!projects.has(projectId)) {
      const roots=session.roots?.length ? session.roots : session.workspace ? [session.workspace] : []
      const name=session.workspace?.split(/[\\/]/).filter(Boolean).at(-1) || '未归入项目'
      projects.set(projectId, session.supplemental
        ? {id:projectId,name:'其他本地记录',roots:[],supplemental:true}
        : {id:projectId,name,roots})
    }
    return {...session,projectId}
  })
  return {projects:[...projects.values()],sessions:rows}
}

module.exports = { createProjectIndex, readDesktopProjects, claudeDesktopRelations, directoryKey, directoryProjects, orderProjects, ranks }
