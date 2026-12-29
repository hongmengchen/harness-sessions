import { sideTree, type Group } from './session-tree.ts'
import type { Session } from './types.ts'

export type ProjectItem = { group: Group; session?: Session }
export type ProjectRow =
  | { kind: 'directories'; key: string; expanded: boolean; count: number }
  | { kind: 'heading'; key: string; id: string; expanded: boolean; group: Group }
  | { kind: 'session'; key: string; session: Session; children: Map<string, Session[]> }
  | { kind: 'empty'; key: string }
  | { kind: 'more'; key: string; id: string; visible: number; remaining: number }

export const itemKey = ({ group, session }: ProjectItem) => session?.key ?? 'empty-project:' + group.id
export const visibleKey = (row: ProjectRow) => row.key
export function projectItems(groups: Group[]): ProjectItem[] {
  const items: ProjectItem[] = []
  for (const group of groups) {
    if (!group.sessions.length) items.push({ group })
    else for (const session of group.sessions) items.push({ group, session })
  }
  return items
}

// Regroup after holding the reading order. The snapshot stores only IDs,
// so titles and memberships still come from the latest result.
export function projectRows(
  items: readonly ProjectItem[],
  options: {
    searching: boolean
    selected?: string
    opened: Record<string, boolean>
    limits: Record<string, number>
    directoriesOpen?: boolean
  },
) {
  const groups = new Map<string, Group>()
  for (const { group, session } of items) {
    let target = groups.get(group.id)
    if (!target) {
      target = { ...group, sessions: [] }
      groups.set(group.id, target)
    }
    if (session) target.sessions.push(session)
  }
  const named: Group[] = [],
    directories: Group[] = []
  for (const group of groups.values()) (group.named ? named : directories).push(group)
  const first = named.find((g) => g.sessions.length) ?? directories.find((g) => g.sessions.length)
  const contains = (group: Group) => !!options.selected && group.sessions.some((s) => s.key === options.selected)
  const rows: ProjectRow[] = []
  let selected: string | undefined
  function section(group: Group, index: number) {
    const id = options.searching ? 'search:' + group.id : group.id
    const expanded =
      options.opened[id] ?? (options.searching || contains(group) || group === first || (group.named && index < 3))
    rows.push({ kind: 'heading', key: 'group:' + id, id, group, expanded })
    if (!expanded) return
    if (!group.sessions.length) {
      rows.push({ kind: 'empty', key: 'empty:' + id })
      return
    }
    const tree = sideTree(group.sessions)
    const root = tree.rootKeys.get(options.selected ?? '')
    if (root) selected = 'row:' + root
    const visible = Math.max(options.limits[id] ?? 5, root ? tree.roots.findIndex((r) => r.key === root) + 1 : 0)
    for (const session of tree.roots.slice(0, visible)) {
      rows.push({ kind: 'session', key: 'row:' + session.key, session, children: tree.children })
    }
    if (tree.roots.length > visible)
      rows.push({ kind: 'more', key: 'more:' + id, id, visible, remaining: tree.roots.length - visible })
  }
  named.forEach(section)
  if (directories.length) {
    const expanded = options.directoriesOpen ?? (options.searching || !named.length || directories.some(contains))
    rows.push({ kind: 'directories', key: 'directories', expanded, count: directories.length })
    if (expanded) directories.forEach(section)
  }
  return { rows, selected }
}
