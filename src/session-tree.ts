import type { Session } from './types.ts'
type Project = { id: string; name: string; roots: string[] }
export type Group = Project & { named: boolean; sessions: Session[] }

export function workspaceKey(workspace: string) {
  if (!workspace) return 'unknown'
  const windows = /^([a-z]:[\\/]|\\\\)/i.test(workspace)
  const normalized = windows
    ? workspace
        .replace(/^\\\\\?\\UNC\\/i, '\\\\')
        .replace(/^\\\\\?\\/, '')
        .replaceAll('\\', '/')
        .toLowerCase()
    : workspace
  return normalized.replace(/\/+$/, '') || '/'
}

export function shortWorkspace(workspace: string) {
  return workspace.split(/[\\/]/).filter(Boolean).at(-1) || workspace || '未知工作目录'
}

export function projectGroups(projects: Project[], sessions: Session[], grouped: boolean) {
  const groups = new Map<string, Group>(
    projects.map((project) => [project.id, { ...project, named: true, sessions: [] }]),
  )
  for (const session of sessions) {
    const pinned = grouped && session.pin != null
    const id = pinned
      ? 'pinned'
      : (grouped && session.groupId) ||
        session.projectId ||
        `${session.provider}:directory:${workspaceKey(session.workspace)}`
    if (pinned && !groups.has(id)) groups.set(id, { id, name: '已置顶', named: true, roots: [], sessions: [] })
    if (!groups.has(id))
      groups.set(id, {
        id,
        named: id === 'unassigned',
        name: id === 'unassigned' ? '未归入项目' : shortWorkspace(session.workspace),
        roots: id === 'unassigned' || !session.workspace ? [] : [session.workspace],
        sessions: [],
      })
    groups.get(id)!.sessions.push(session)
  }
  for (const group of groups.values()) {
    if (!grouped) continue
    const rank = (s: Session) => s.pin ?? (s.groupId ? s.sectionPosition : s.position) ?? Number.MAX_SAFE_INTEGER
    group.sessions.sort((a, b) => rank(a) - rank(b) || (b.sortStamp ?? b.updatedAt) - (a.sortStamp ?? a.updatedAt))
  }
  return [...groups.values()].sort((a, b) => Number(b.id === 'pinned') - Number(a.id === 'pinned'))
}

export function sideTree(sessions: Session[]) {
  const rows = new Map(sessions.map((s) => [s.key, s]))
  const children = new Map<string, Session[]>(),
    roots: Session[] = []
  // Resolve each ancestry chain once. A cycle makes all its descendants
  // independent roots, matching the fallback used by the previous tree.
  const rootKeys = new Map<string, string>()
  const cyclic = new Set<string>()
  const parentOf = (row: Session) => (row.parentId ? row.provider + ':' + row.parentId : undefined)
  for (const session of sessions) {
    const path = new Set<string>()
    let cursor: Session | undefined = session
    let root = session.key
    while (cursor && !rootKeys.has(cursor.key) && !path.has(cursor.key)) {
      path.add(cursor.key)
      root = cursor.key
      const next = parentOf(cursor)
      cursor = next ? rows.get(next) : undefined
    }
    const cycle = cursor && (cyclic.has(cursor.key) || path.has(cursor.key))
    if (cursor) root = rootKeys.get(cursor.key) ?? root
    for (const key of path) {
      rootKeys.set(key, cycle ? key : root)
      if (cycle) cyclic.add(key)
    }
    const parent = parentOf(session)
    if (cycle || !parent || !rows.has(parent)) roots.push(session)
    else {
      const list = children.get(parent) ?? []
      list.push(session)
      children.set(parent, list)
    }
  }
  return { roots, children, rootKeys }
}

export function selectedRoot(selected: Session | null, sessions: Session[]) {
  if (!selected) return ''
  return sideTree(sessions).rootKeys.get(selected.key) ?? selected.key
}

export function relativeTime(value: number, now: number) {
  if (!Number.isFinite(value) || value <= 0) return '—'
  const minutes = Math.floor((now - value) / 60000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return minutes + 'm'
  if (minutes < 1440) return Math.floor(minutes / 60) + 'h'
  return Math.floor(minutes / 1440) + 'd'
}

export function mergeSessions<T extends { id: string }>(first: T[], second: T[]) {
  return [...new Map([...first, ...second].map((session) => [session.id, session])).values()]
}
