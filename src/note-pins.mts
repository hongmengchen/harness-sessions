import type { Pin } from '../v2/api/client.ts'
import { isPending, type TaskStatus } from '../electron/note-markdown.mjs'
type Identity = { provider: string; id: string }
type Note = Identity & { items: TaskStatus[]; sessions?: Identity[] }
type Entry = { key: string; updatedAt: number }
const newest = (a: Entry, b: Entry) =>
  (Number.isFinite(b.updatedAt) ? b.updatedAt : 0) - (Number.isFinite(a.updatedAt) ? a.updatedAt : 0) ||
  a.key.localeCompare(b.key)

export function pinnedNoteSessions<T extends Entry>(sessions: T[], notes: Note[], settings?: Pin | null) {
  if (!settings?.enabled) return []
  const available = new Map(sessions.map((session) => [session.key, session]))
  const pinned = new Map<string, T>()
  for (const note of notes) {
    if (settings.pendingOnly && !note.items.some(isPending)) continue
    const matches = (note.sessions || [note])
      .map((session) => available.get(session.provider + ':' + session.id))
      .filter((entry): entry is T => entry !== undefined)
      .sort(newest)
    for (const session of settings.onePerNote ? matches.slice(0, 1) : matches) pinned.set(session.key, session)
  }
  return [...pinned.values()].sort(newest)
}
