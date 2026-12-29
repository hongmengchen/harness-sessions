import type { NoteMember, NoteTask, Pin, Project, Provider, Session as SessionRecord } from '../v2/api/client'
import type { Result } from '../v2/api'

export type Identity = Pick<NoteMember, 'provider' | 'id'>
export type Session = SessionRecord & {
  key: string
  providerName: string
  orphan?: boolean
  mainRoot?: string
  groupId?: string
  pin?: number
  position?: number
  sectionPosition?: number
  sortStamp?: number
}
export type Page = Provider & { retrySearch?: boolean; pageError?: string }
export type Catalog = { providers: Page[]; projects?: Project[] }
export type Source = { key: string; href: string }
export type Focus = { key: string; pos?: number }
export type KeyboardRequest = { action: 'edit' | 'focus'; id: number }
export type Cursors = Record<string, number | null>
export type Results = { sessions: Session[]; cursors: Cursors; errors: string[] }
export type Jump = (href: string, origin?: Identity) => void
export type OpenNote = (member: NoteMember, pos?: number) => void
export type Search = (query: string, cursors?: Cursors) => Promise<Results>
export type LinkProps = {
  candidates: Session[]
  openSession: OpenNote
  searchSessions: Search
}
export type NotePatch = {
  session: NoteMember
  items: NoteTask[]
  body: string
  noteId?: string
  linkId?: string
  shared?: boolean
  sessions?: NoteMember[]
}
export type ProjectRequest = {
  project?: string
  agent?: string
  id?: string
  initial?: boolean
  fromTray?: boolean
  fromPet?: boolean
  focusNote?: boolean
}
export type Hook = 'codex-hooks' | 'claude-hooks' | 'antigravity-hooks'
export type View = 'recent' | 'projects'
type Events = Record<Hook, Result<'codex-hooks'>> & {
  'notes-changed': Identity & { sessions?: Identity[] }
  'note-auto-sort': boolean
  'session-content-default': boolean
  'note-pin': Pin
  'list-view': View
  'session-view': View
  mode: boolean
  project: ProjectRequest
  'external-session': ProjectRequest
  'pet-context-request': undefined
  'session-changed': Identity & { action: string }
  visibility: boolean
}

declare global {
  interface Window {
    desk: {
      invoke(method: string, ...args: unknown[]): Promise<unknown>
      on<K extends keyof Events>(name: K, callback: (payload: Events[K]) => void): () => void
      route?: (action: 'resume' | 'git', target: ProjectRequest) => Promise<unknown>
      linked?: (action: 'review', target: ProjectRequest) => Promise<unknown>
    }
  }
}
declare module 'react' {
  interface CSSProperties {
    '--note-width'?: string
    '--note-hue'?: number | string
  }
}
