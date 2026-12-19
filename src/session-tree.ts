interface Session {
  id:string; key:string; provider:string; workspace:string; updatedAt:number
  parentId?:string; projectId?:string; groupId?:string; pin?:number
  position?:number; sectionPosition?:number; sortStamp?:number
}
type Project = {id:string; name:string; roots:string[]}
type Group = Project & {named:boolean; sessions:Session[]}

export function workspaceKey(workspace:string) {
  if (!workspace) return 'unknown'
  const windows = /^([a-z]:[\\/]|\\\\)/i.test(workspace)
  const normalized = windows ? workspace.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '').replaceAll('\\', '/').toLowerCase() : workspace
  return normalized.replace(/\/+$/, '') || '/'
}

export function shortWorkspace(workspace:string) {
  return workspace.split(/[\\/]/).filter(Boolean).at(-1) || workspace || '未知工作目录'
}

export function projectGroups(projects:Project[], sessions:Session[], grouped:boolean) {
  const groups = new Map<string,Group>(projects.map(project => [project.id, { ...project, named: true, sessions: [] }]))
  for (const session of sessions) {
    const pinned=grouped && session.pin!=null
    const id=pinned ? 'pinned' : (grouped && session.groupId) || session.projectId || `${session.provider}:directory:${workspaceKey(session.workspace)}`
    if (pinned && !groups.has(id)) groups.set(id,{id,name:'已置顶',named:true,roots:[],sessions:[]})
    if (!groups.has(id)) groups.set(id, {
      id, named: id === 'unassigned', name: id === 'unassigned' ? '未归入项目' : shortWorkspace(session.workspace),
      roots: id === 'unassigned' || !session.workspace ? [] : [session.workspace], sessions: []
    })
    groups.get(id)!.sessions.push(session)
  }
  for(const group of groups.values()){
    if(!grouped)continue
    const rank=(s:Session)=>s.pin ?? (s.groupId ? s.sectionPosition : s.position) ?? Number.MAX_SAFE_INTEGER
    group.sessions.sort((a,b)=>rank(a)-rank(b) || (b.sortStamp??b.updatedAt)-(a.sortStamp??a.updatedAt))
  }
  return [...groups.values()].sort((a,b)=>Number(b.id==='pinned')-Number(a.id==='pinned'))
}

export function sideTree(sessions:Session[]) {
  const rows = new Map(sessions.map(s => [s.key,s]))
  const children = new Map<string,Session[]>(), roots:Session[] = []
  // Resolve each ancestry chain once. A cycle makes all its descendants
  // independent roots, matching the fallback used by the previous tree.
  const cyclic = new Map<string,boolean>()
  const parentOf = (row:Session) => row.parentId ? row.provider+':'+row.parentId : undefined
  for (const session of sessions) {
    const path = new Set<string>()
    let cursor:Session|undefined = session
    while (cursor && !cyclic.has(cursor.key) && !path.has(cursor.key)) {
      path.add(cursor.key)
      const next = parentOf(cursor)
      cursor = next ? rows.get(next) : undefined
    }
    const cycle = cursor ? cyclic.get(cursor.key) ?? true : false
    for (const key of path) cyclic.set(key,cycle)
    const parent = parentOf(session)
    if (cycle || !parent || !rows.has(parent)) roots.push(session)
    else {
      const list = children.get(parent) ?? []
      list.push(session)
      children.set(parent,list)
    }
  }
  return { roots, children }
}

export function selectedRoot(selected:Session|null, sessions:Session[]) {
  if (!selected) return ''
  const rows = new Map(sessions.map(session=>[session.key,session]))
  const seen = new Set()
  let row = rows.get(selected.key)
  if (!row) return selected.key
  while (row.parentId) {
    if (seen.has(row.key)) return selected.key
    seen.add(row.key)
    const parent = rows.get(row.provider+':'+row.parentId)
    if (!parent) break
    row = parent
  }
  return row.key
}

export function relativeTime(value:number, now:number) {
  if (!Number.isFinite(value) || value <= 0) return '—'
  const minutes = Math.floor((now-value)/60000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return minutes+'m'
  if (minutes < 1440) return Math.floor(minutes/60)+'h'
  return Math.floor(minutes/1440)+'d'
}

export function mergeSessions<T extends {id:string}>(first:T[], second:T[]) {
  return [...new Map([...first, ...second].map(session => [session.id, session])).values()]
}
