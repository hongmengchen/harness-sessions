import { Input, Button } from './hd/controls'
import type { NoteMember, NoteDocument, NoteRow, NoteSnapshot, NoteTask, NoteVersion } from '../v2/api/client'
import type { Task, Block } from '../electron/note-markdown.mjs'
import type { NoteView } from './note-editor'
import type {
  Focus,
  Identity,
  Jump,
  KeyboardRequest,
  LinkProps,
  NotePatch,
  OpenNote,
  Results,
  Session,
} from './types'
import type { Components } from 'react-markdown'
import type { Element as MarkdownElement } from 'hast'

type Marker = Pick<NoteRow, 'linkId' | 'shared' | 'referenceOnly'> & { count: number; hue: number; sessions: NoteMember[] }
type NotebookProps = LinkProps & {
  session: Session
  tab: string
  setTab: (next: string) => void
  details: React.ReactNode
  capture: { text: string } | null
  focus: Focus | null
  jump: Jump
  autoSort: boolean
  keyboardRequest: KeyboardRequest | null
  contentVisible: boolean
  expandContent: React.RefObject<HTMLButtonElement | null>
  showContent: () => void
}
type NoteLinksProps = LinkProps & {
  session: Session
  note: NoteDocument
  active: boolean
  dragging: boolean
  dropped: Partial<Identity> | null
  prepare: () => Promise<{ revision?: string; noteId?: string }>
  clearDrop: () => void
  onChanged: () => void
}
type HistoryProps = {
  session: Session
  noteId: string
  readOnly: boolean
  onRestore: (id: string) => Promise<void>
  onClose: () => void
}
type ImageProps = { session: Session; src: string; alt?: string; assetScope: string }
type PreviewProps = {
  session: Session
  body: string
  items: Task[]
  change: (text: string) => void
  jump: Jump
  onSort: (before: string, after: string) => void
  autoSort: boolean
  owner?: Identity
  assetScope: string
}
type PreviewData = Pick<PreviewProps, 'session' | 'items' | 'jump' | 'autoSort' | 'owner' | 'assetScope'> & {
  toggle: (position: number) => void
  markers: Set<number | null>
  blocks: Map<number, { block: Block; id: number; first: boolean; last: boolean }>
  changeBlock: (marker: number, mode: string) => void
}
type Draft = { body: string; rev?: string; noteId?: string }
type EditorState = {
  alive: boolean
  initialized: boolean
  text: string
  dirty: boolean
  rev?: string
  noteId?: string
  last?: { text: string }
  focus?: Focus
  writing?: boolean
  blocked?: boolean
  composing?: boolean
  timer?: ReturnType<typeof setTimeout>
}

import { invoke } from '../v2/api'
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
import {
  Check,
  Code2,
  GripVertical,
  History,
  ImagePlus,
  Link2,
  ListPlus,
  PanelLeftOpen,
  PanelRightClose,
  PencilLine,
  NotebookPen,
  FileText,
  RefreshCw,
  Save,
  SlidersHorizontal,
} from 'lucide-react'
import { checklist, isPending, normalize, setBlockSort, taskBlocks, taskProgress, toggleTask } from '../electron/note-markdown.mjs'
import { installTaskSorting, sortableMarkers } from './task-sort.ts'
import { captureTaskMotion } from './note-motion.ts'
import { browserSourceOffset, noteTextPositions } from './note-caret.ts'
import { useNoteImageMenu, getSavedImageWidth, saveImageWidth } from './note-image-menu.tsx'
import { ipcMessage as reason } from './api.ts'
import { notebookError, normalizeNotes } from './notebook-data.mts'
import { DeviceNotes } from './note-connect'
import { NoteMarker, noteHue, shortNoteId } from './note-marker'
import './notebook.css'

const NoteEditor = React.lazy(() => import('./note-editor.tsx').then((m) => ({ default: m.NoteEditor })))
export const Markers = React.createContext<Record<string, Marker>>({})
export const SESSION_DRAG_TYPE = 'application/x-harness-session'
let activeSessionDrag: Identity | null = null
export function setSessionDrag(value: Identity | null) {
  activeSessionDrag = value || null
}
export function isSessionDragEvent(e: Pick<React.DragEvent, 'dataTransfer'>) {
  if (activeSessionDrag) return true
  return Array.from(e.dataTransfer?.types || []).some((t) => String(t).toLowerCase() === SESSION_DRAG_TYPE)
}
const identity = ({ provider, id, title, workspace }: Partial<NoteMember>) => ({ provider, id, title, workspace })
type ChangeAction = 'get' | 'save' | 'toggle' | 'review'
function call(action: 'list', session?: Partial<NoteMember>, data?: object): Promise<unknown>
function call(action: 'asset' | 'image', session: NoteMember, data: object): Promise<string>
function call(action: ChangeAction, session: NoteMember, data?: object): Promise<NoteDocument>
function call(action: 'link' | 'unlink', session: NoteMember, data: object): Promise<unknown>
async function call(action: string, session: Partial<NoteMember> = {}, data: object = {}): Promise<unknown> {
  const result = await invoke('notebook', action, identity(session), { ...data })
  if (action === 'image' || action === 'asset') {
    if (typeof result !== 'string') throw Error('附件响应不可用。')
  } else if (action !== 'list' && action !== 'link' && action !== 'unlink') {
    if (
      !result ||
      typeof result !== 'object' ||
      !('body' in result) ||
      typeof result.body !== 'string' ||
      !('revision' in result) ||
      typeof result.revision !== 'string'
    )
      throw Error('笔记响应不完整，请重新加载。')
  }
  return result
}
const pending = new Map<string, Promise<unknown>>()
const drafts = new Map<string, Draft>()
// The list and the editor can show different members of the same shared note.
// Route changes through the open document so its draft and undo history survive.
type TaskChange = (row: NoteRow, pos: number) => void
const taskEditors = new Map<string, TaskChange>()
const localNoteListeners = new Set<(patch: NotePatch) => void>()
const noteRefreshListeners = new Set<() => void>()

function emitLocalNote(patch: NotePatch) {
  for (const fn of localNoteListeners) fn(patch)
}
function emitNotesRefresh() {
  for (const fn of noteRefreshListeners) fn()
}

// Serialize writes per session even when React switches to a different reader.
function queue<T>(key: string, work: () => Promise<T> | T) {
  const next = (pending.get(key) || Promise.resolve()).catch(() => {}).then(work)
  pending.set(key, next)
  const finish = () => {
    if (pending.get(key) === next) pending.delete(key)
  }
  next.then(finish, finish)
  return next
}

export function useNotebooks(query: string) {
  const [rows, setRows] = useState<NoteRow[]>([])
  const [loaded, setLoaded] = useState(false)
  const [matches, setMatches] = useState<NoteRow[]>([])
  const [version, bump] = useState(0)
  const [error, report] = useState('')
  useEffect(() => {
    const refresh = () => bump((n) => n + 1)
    const applyLocal = ({ session, noteId, linkId, shared, items, sessions, body }: NotePatch) => {
      if (!session || !Array.isArray(items)) return
      const targetKey = session.provider + ':' + session.id
      setRows((prev) => {
        const idx = prev.findIndex(
          (row) =>
            (noteId && row.noteId === noteId) ||
            (row.sessions || [row]).some((s) => s.provider + ':' + s.id === targetKey),
        )
        if (idx >= 0) {
          const cur = prev[idx]
          const nextRow = {
            ...cur,
            linkId: linkId ?? cur.linkId,
            shared: shared ?? cur.shared,
            referenceOnly: false,
            items,
            ...(body !== undefined ? { body } : {}),
            ...(Array.isArray(sessions) && sessions.length ? { sessions } : {}),
          }
          const copy = prev.slice()
          copy[idx] = nextRow
          return copy
        }
        // Brand-new note created in this session: surface its badge immediately.
        if (!items.length && !(body || '').trim()) return prev
        return [
          {
            provider: session.provider,
            id: session.id,
            title: session.title,
            workspace: session.workspace,
            noteId: noteId || targetKey,
            linkId,
            shared,
            sessions: Array.isArray(sessions) && sessions.length ? sessions : [session],
            items,
            body: body || '',
            revision: '',
          },
          ...prev,
        ]
      })
    }
    const off = window.desk.on('notes-changed', refresh)
    window.addEventListener('focus', refresh)
    localNoteListeners.add(applyLocal)
    noteRefreshListeners.add(refresh)
    return () => {
      off?.()
      window.removeEventListener('focus', refresh)
      localNoteListeners.delete(applyLocal)
      noteRefreshListeners.delete(refresh)
    }
  }, [])
  useEffect(() => {
    let live = true
    call('list')
      .then((data) => {
        if (!live) return
        setRows(normalizeNotes(data))
        report(notebookError(data))
        setLoaded(true)
      })
      .catch((e) => {
        if (live) {
          report(reason(e))
          setLoaded(true)
        }
      })
    return () => {
      live = false
    }
  }, [version])
  useEffect(() => {
    setMatches([])
    if (!query) return
    let live = true
    const timer = setTimeout(
      () =>
        call('list', {}, { query })
          .then((data) => {
            if (live) {
              setMatches(normalizeNotes(data))
              if (notebookError(data)) report(notebookError(data))
            }
          })
          .catch((e) => report(reason(e))),
      180,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [query, version])
  const markers = useMemo(
    () =>
      Object.fromEntries(
        rows.flatMap((row) => {
          const sessions = row.sessions || [row]
          const marker = {
            count: row.items.filter(isPending).length,
            hue: noteHue(row.linkId || row.noteId || row.provider + ':' + row.id),
            linkId: row.linkId,
            shared: row.shared,
            referenceOnly: row.referenceOnly,
            sessions,
          }
          return sessions.map((s) => [s.provider + ':' + s.id, marker])
        }),
      ),
    [rows],
  )
  async function toggle(row: NoteRow, pos: number) {
    try {
      const editor = taskEditors.get(row.noteId)
      if (editor) return editor(row, pos)
      const result = await queue(row.noteId || row.provider + ':' + row.id, () =>
        call('toggle', row, { revision: row.revision, noteId: row.noteId, pos }),
      )
      if (result?.body !== undefined) {
        emitLocalNote({
          session: row,
          noteId: result.noteId || row.noteId,
          linkId: result.linkId,
          shared: !!(result.shared || result.remote),
          sessions: result.sessions || row.sessions,
          items: checklist(result.body),
          body: result.body,
        })
      }
      emitNotesRefresh()
    } catch (e) {
      report(reason(e))
    }
  }
  const visible = useMemo(() => rows.filter(row => !row.referenceOnly), [rows])
  return { rows: query ? matches : visible, allRows: rows, loaded, markers, error, toggle }
}

export function NoteResults({
  rows,
  open,
  toggle,
  todo,
  logo,
}: {
  rows: NoteRow[]
  open: OpenNote
  toggle: TaskChange
  todo: boolean
  logo: (id: string) => React.ReactNode
}) {
  const groups = new Map<string, { row: NoteRow; task: NoteTask | null }[]>()
  for (const row of rows) {
    const items = todo ? row.items.filter(isPending) : [null]
    if (!items.length) continue
    const group = row.workspace || '其他会话'
    if (!groups.has(group)) groups.set(group, [])
    for (const task of items) groups.get(group)!.push({ row, task })
  }
  return (
    <div className="note-results">
      {!groups.size && todo && <p className="session-empty">暂无待办。在笔记中输入「[ ] 任务」即可添加。</p>}
      {[...groups].map(([name, entries]) => (
        <section key={name}>
          <h4 title={name}>
            {name.split(/[\\/]/).at(-1)} · {entries.length}
          </h4>
          {entries.map(({ row, task }) => (
            <div key={row.provider + row.id + ':' + task?.pos}>
              {task && (
                <input
                  type="checkbox"
                  aria-label={'完成 ' + task.label}
                  checked={false}
                  onChange={() => toggle(row, task.pos)}
                />
              )}
              <button onClick={() => open(row, task?.pos)} title={row.title}>
                {task && (task.label || '待填写')}
                <small>
                  {logo(row.provider)}
                  {row.title}
                  {row.sessions && row.sessions.length > 1 && ' · 共享 ' + row.sessions.length + ' 个会话'}
                </small>
              </button>
            </div>
          ))}
        </section>
      ))}
    </div>
  )
}

function Picture({ session, src, alt, assetScope }: ImageProps) {
  const [loaded, set] = useState<{ key: string; src: string; url?: string; error?: boolean } | null>(null)
  const [width, setWidth] = useState(() => getSavedImageWidth(src))
  const frame = useRef<HTMLSpanElement>(null)
  const valid = typeof src === 'string' && /^assets\/[a-f0-9]{64}\.(png|jpeg|webp)$/.test(src)
  const current = loaded?.key === assetScope && loaded?.src === src ? loaded : null
  useEffect(() => {
    setWidth(getSavedImageWidth(src))
  }, [src])
  useEffect(() => {
    let live = true
    if (valid)
      call('asset', session, { src })
        .then((url) => {
          if (live) set({ key: assetScope, src, url })
        })
        .catch(() => {
          if (live) set({ key: assetScope, src, error: true })
        })
    return () => {
      live = false
    }
  }, [src, assetScope])
  function startResize(event: React.PointerEvent) {
    event.preventDefault()
    event.stopPropagation()
    const el = frame.current
    if (!el) return
    const startX = event.clientX
    const startW = el.getBoundingClientRect().width
    const maxW = Math.max(200, (el.parentElement?.clientWidth || innerWidth) - 4)
    let latestW = startW
    el.dataset.resizing = 'true'
    const onMove = (e: PointerEvent) => {
      latestW = Math.max(80, Math.min(maxW, Math.round(startW + (e.clientX - startX))))
      setWidth(latestW)
    }
    const onUp = () => {
      delete el.dataset.resizing
      saveImageWidth(src, latestW)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }
  if (current?.url)
    return (
      <span ref={frame} className="note-image-frame" style={width ? { width: width + 'px' } : undefined}>
        <img
          src={current.url}
          alt={alt || '截图'}
          data-note-image={src}
          tabIndex={0}
          title="右键查看大图或复制图片，拖拽右下角等比例缩放"
        />
        <span
          className="note-image-resize-handle"
          role="separator"
          aria-label="等比例缩放图片"
          title="拖拽等比例缩放"
          onPointerDown={startResize}
        />
      </span>
    )
  if (valid && !current?.error) return <span className="note-image-loading">图片加载中…</span>
  return (
    <span>
      〔{alt || '图片'} · {valid ? '附件不可用' : '仅显示本笔记附件'}〕
    </span>
  )
}

// Stable component types preserve image state when a checkbox or save status changes.
const PreviewContext = React.createContext<PreviewData | null>(null)
function PreviewLink({ href = '', children }: React.ComponentProps<'a'>) {
  const { jump, owner } = React.useContext(PreviewContext)!
  const match = /^#source-([af])-([0-9a-f]{64})(?:-(codex|claude|antigravity)-(.+))?$/.exec(href)
  if (!match) return <span>{children}</span>
  let origin = owner
  if (match[3])
    try {
      origin = { provider: match[3], id: decodeURIComponent(match[4]) }
    } catch {
      return <span>{children}</span>
    }
  return (
    <button className="original" onClick={() => jump('#source-' + match[1] + '-' + match[2], origin)}>
      {children} ↗
    </button>
  )
}
function PreviewImage({ src = '', alt }: React.ComponentProps<'img'>) {
  const { session, assetScope } = React.useContext(PreviewContext)!
  return <Picture session={session} src={src} alt={alt} assetScope={assetScope} />
}
function PreviewItem({ node, children }: { node?: MarkdownElement; children?: React.ReactNode }) {
  const { items, toggle, markers, blocks, changeBlock, autoSort } = React.useContext(PreviewContext)!
  const task = items.find((t) => t.start === node?.position?.start.offset)
  const sortable = task && markers.has(task.pos - 1)
  const info = task && blocks.get(task.pos - 1),
    block = info?.first ? info.block : null
  return (
    <li
      className={
        task
          ? 'note-task note-has-grip' +
            (sortable ? ' note-sortable' : '') +
            (block ? ' note-block-start' : '') +
            (info?.first ? ' note-block-first' : '') +
            (info?.last ? ' note-block-last' : '')
          : ''
      }
      data-note-block-group={info?.id}
      data-task={task?.pos}
      data-done={task?.done}
    >
      {task && (
        <button
          type="button"
          className="note-task-grip"
          draggable={!!sortable}
          data-note-task={task.pos - 1}
          title={sortable ? '拖动排序，长按或按 Enter 复制任务' : '长按或按 Enter 复制任务'}
          aria-label={
            (sortable ? '调整任务顺序：' : '复制任务：') +
            (task.label || '待办') +
            (sortable ? '。按上下方向键移动，长按或按 Enter 复制' : '。长按或按 Enter 复制')
          }
        >
          <GripVertical size={14} />
        </button>
      )}
      {task && block && (
        <span
          className={'note-block-mode' + (block.mode === 'inherit' ? '' : ' customized')}
          title={
            '待办块自动排序：' +
            (block.mode === 'inherit'
              ? '跟随全局（' + (autoSort ? '开启' : '关闭') + '）'
              : block.mode === 'on'
                ? '开启'
                : '关闭')
          }
        >
          <SlidersHorizontal size={14} />
          <span>{block.mode === 'inherit' ? '跟随全局' : block.mode === 'on' ? '开启' : '关闭'}</span>
          <select
            aria-label={'待办块排序：' + (task.label || '待办')}
            value={block.mode}
            onChange={(e) => changeBlock(task.pos - 1, e.target.value)}
          >
            <option value="inherit">跟随全局</option>
            <option value="on">开启</option>
            <option value="off">关闭</option>
          </select>
        </span>
      )}
      {task && (
        <input
          type="checkbox"
          aria-label={task.label || '待办'}
          checked={task.done}
          onChange={() => toggle(task.pos)}
        />
      )}
      {children}
    </li>
  )
}
const previewComponents: Components = { a: PreviewLink, img: PreviewImage, input: () => null, li: PreviewItem }

function Preview({ session, body, items, change, jump, onSort, autoSort, owner, assetScope }: PreviewProps) {
  const container = useRef<HTMLDivElement>(null),
    latest = useRef({ body, change, onSort })
  latest.current = { body, change, onSort }
  const markers = React.useMemo(() => sortableMarkers(body), [body])
  const blocks = React.useMemo(
    () =>
      new Map(
        taskBlocks(body).flatMap((block) =>
          block.rows.map(
            (row, index) =>
              [
                row.marker,
                { block, id: block.rows[0].marker, first: index === 0, last: index === block.rows.length - 1 },
              ] as const,
          ),
        ),
      ),
    [body],
  )
  useEffect(
    () =>
      installTaskSorting(container.current, {
        read: () => latest.current.body,
        apply: (result, before) => {
          latest.current.onSort(before, result.body)
          latest.current.change(result.body)
        },
      }),
    [session.key],
  )
  function toggle(pos: number) {
    const result = toggleTask(body, pos, autoSort === true)
    if (!result) return
    const animate = result.moved ? captureTaskMotion(container.current) : () => {}
    if (result.moved) onSort(result.unsorted, result.body)
    change(result.body)
    animate()
  }
  function changeBlock(marker: number, mode: string) {
    const result = setBlockSort(body, marker, mode)
    if (result) change(result.body)
  }
  function hover(event: React.MouseEvent) {
    if (!(event.target instanceof Element)) return
    const id = event.target.closest<HTMLElement>('[data-note-block-group]')?.dataset.noteBlockGroup
    for (const row of container.current!.querySelectorAll<HTMLElement>('[data-note-block-group]'))
      row.classList.toggle('note-block-hover', id !== undefined && row.dataset.noteBlockGroup === id)
  }
  return (
    <div
      ref={container}
      className="session-markdown note-preview"
      onMouseOver={hover}
      onMouseLeave={() => {
        for (const row of container.current!.querySelectorAll<HTMLElement>('.note-block-hover'))
          row.classList.remove('note-block-hover')
      }}
    >
      <PreviewContext.Provider
        value={{ session, assetScope, items, toggle, jump, owner, markers, blocks, changeBlock, autoSort }}
      >
        <Markdown
          skipHtml
          remarkPlugins={[gfm]}
          rehypePlugins={[noteTextPositions]}
          components={previewComponents}
        >
          {body}
        </Markdown>
      </PreviewContext.Provider>
    </div>
  )
}

function NoteLinks({
  session,
  note,
  candidates = [],
  searchSessions,
  openSession,
  prepare,
  active,
  dropped,
  clearDrop,
  onChanged,
  dragging,
}: NoteLinksProps) {
  const [query, setQuery] = useState('')
  const [remote, setRemote] = useState<Results>({ sessions: [], cursors: {}, errors: [] })
  const [searching, setSearching] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const search = useRef(searchSessions),
    searchId = useRef(0),
    working = useRef(false),
    list = useRef<HTMLUListElement>(null),
    input = useRef<HTMLInputElement>(null),
    focusIndex = useRef<number | null>(null)
  search.current = searchSessions
  useEffect(() => {
    let live = true
    searchId.current++
    setRemote({ sessions: [], cursors: {}, errors: [] })
    if (!active || !query.trim() || !search.current) {
      setSearching(false)
      return
    }
    setSearching(true)
    const timer = setTimeout(
      () =>
        search
          .current(query.trim())
          .then((result) => {
            if (live) setRemote(result)
          })
          .catch((e) => {
            if (live) setRemote({ sessions: [], cursors: {}, errors: [reason(e)] })
          })
          .finally(() => {
            if (live) setSearching(false)
          }),
      250,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [active, query])
  const markers = React.useContext(Markers)
  const members = (note.sessions || [session]).map(m => m.title ? m :
    candidates.find(s => s.provider === m.provider && s.id === m.id) ?? m)
  const ids = new Set(members.map((s) => s.provider + ':' + s.id))
  const memberKeys = members.map((s) => s.provider + ':' + s.id).join('|')
  const term = query.trim().toLocaleLowerCase()
  const options = [
    ...new Map([...candidates, ...remote.sessions].map((s) => [s.provider + ':' + s.id, s])).values(),
  ]
    .filter(
      (s) =>
        !ids.has(s.provider + ':' + s.id) &&
        [s.title, s.workspace, s.id, shortNoteId(markers[s.provider + ':' + s.id]?.linkId)].some((v) =>
          String(v || '')
            .toLocaleLowerCase()
            .includes(term),
        ),
    )
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  async function change(action: 'link' | 'unlink', other: NoteMember) {
    if (working.current) {
      setNotice('正在处理，请稍后再试')
      return
    }
    if (
      !other ||
      !['codex', 'claude', 'antigravity'].includes(other.provider) ||
      typeof other.id !== 'string' ||
      !other.id
    ) {
      setError('无法识别拖入的会话')
      return
    }
    if (action === 'link' && ids.has(other.provider + ':' + other.id)) {
      setNotice('该会话已关联')
      setError('')
      return
    }
    working.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await call(action, session, { ...(await prepare()), other })
      setNotice(action === 'link' ? '已关联 ' + (other.title || '会话') : '已移除关联')
      emitNotesRefresh()
      onChanged()
    } catch (e) {
      focusIndex.current = null
      setError(reason(e))
    } finally {
      working.current = false
      setBusy(false)
    }
  }
  useEffect(() => {
    if (!active || !dropped) return
    const match = candidates.find((s) => s.provider === dropped.provider && s.id === dropped.id)
    if (match) change('link', match)
    else setError('无法识别该会话，请刷新列表后重试')
    clearDrop()
  }, [active, dropped])
  useLayoutEffect(() => {
    if (focusIndex.current === null) return
    const index = focusIndex.current
    focusIndex.current = null
    if (document.activeElement !== document.body && document.activeElement?.isConnected) return
    const rows = [...list.current!.querySelectorAll('li')]
    const row = rows[Math.min(index, rows.length - 1)]
    ;(row?.querySelector<HTMLButtonElement>('button:not(:disabled)') || input.current)?.focus({
      preventScroll: true,
    })
  }, [memberKeys])
  async function more() {
    const request = searchId.current
    setSearching(true)
    try {
      const next = await search.current(query.trim(), remote.cursors)
      if (request === searchId.current)
        setRemote((previous) => ({ ...next, sessions: [...previous.sessions, ...next.sessions] }))
    } catch (e) {
      if (request === searchId.current) setError(reason(e))
    } finally {
      if (request === searchId.current) setSearching(false)
    }
  }
  return (
    <section
      id="note-panel-links"
      role="tabpanel"
      aria-labelledby="note-tab-links"
      hidden={!active}
      className="note-links"
      data-dragging={dragging}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && query && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
          e.preventDefault()
          e.stopPropagation()
          searchId.current++
          setQuery('')
          setNotice('')
          setError('')
        }
      }}
    >
      <div className="note-links-heading">
        已关联 <span>{members.length}</span>
        {(members.length > 1 || note.remote || note.shared || note.body.trim()) && <NoteMarker id={note.linkId} />}
      </div>
      <ul ref={list} aria-label="已关联的会话">
        {members.map((member, index) => {
          const current = member.provider === session.provider && member.id === session.id
          const original = !note.remote && member.provider === note.meta?.provider && member.id === note.meta?.id
          return (
            <li key={member.provider + ':' + member.id}>
              <button
                className="note-link-name"
                disabled={current}
                onClick={() => openSession(member)}
                title={[member.title, member.workspace, member.id].filter(Boolean).join('\n')}
              >
                <span>{member.title || '未命名会话'}</span>
                <small>
                  {member.provider}
                  {current ? ' · 当前会话' : ''}
                  {original ? ' · 原会话' : ''}
                </small>
              </button>
              {members.length > 1 && (
                <button
                  disabled={busy}
                  title="移除后该会话将不再显示此笔记"
                  aria-label={'移除关联 ' + member.title}
                  onClick={(e) => {
                    if (document.activeElement === e.currentTarget) focusIndex.current = index
                    change('unlink', member)
                  }}
                >
                  移除
                </button>
              )}
            </li>
          )
        })}
      </ul>
      <label>
        添加会话
        <Input
          ref={input}
          type="search"
          aria-label="搜索要关联的会话"
          placeholder="搜索标题、目录或笔记标识"
          maxLength={300}
          value={query}
          onChange={(e) => {
            searchId.current++
            setQuery(e.target.value)
            setError('')
            setNotice('')
          }}
        />
      </label>
      <div className="note-link-drop">
        <Link2 size={14} />
        {dragging ? '松开以关联会话' : '拖入左侧会话，或从下方选择'}
      </div>
      {notice && (
        <p className="note-link-status" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="note-link-error" role="alert">
          {error}
        </p>
      )}
      <div className="note-link-options" aria-label="可关联的会话">
        {options.slice(0, 30).map((option) => (
          <button
            key={option.provider + ':' + option.id}
            disabled={busy}
            onClick={() => change('link', option)}
            title={[option.title, option.workspace, option.id].filter(Boolean).join('\n')}
          >
            <span>
              {option.title || '未命名会话'}
              <small>
                {option.provider} · {option.workspace || '未知目录'}
              </small>
            </span>
            <NoteMarker id={markers[option.provider + ':' + option.id]?.linkId} />
            <span>关联</span>
          </button>
        ))}
        {options.length > 30 && <p>显示前 30 条，可继续输入关键词缩小范围。</p>}
        {!options.length && !searching && <p role="status">{term ? '没有找到匹配的会话' : '暂无其他会话'}</p>}
        {searching && <p role="status">正在搜索会话…</p>}
        {!searching && Object.values(remote.cursors).some((cursor) => cursor != null) && (
          <Button variant="outline" size="sm" onClick={more}>
            搜索更早的会话
          </Button>
        )}
      </div>
      {remote.errors.length > 0 && <p role="alert">部分会话搜索失败：{remote.errors.join('；')}</p>}
    </section>
  )
}

function NoteHistory({ session, noteId, readOnly, onRestore, onClose }: HistoryProps) {
  const [list, setList] = useState<NoteSnapshot[] | null>(null),
    [preview, setPreview] = useState<NoteVersion | null>(null)
  const [busy, setBusy] = useState(true),
    [error, setError] = useState(''),
    [confirm, setConfirm] = useState(false)
  const close = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    let active = true
    close.current?.focus()
    invoke('note-history', 'list', identity(session), { noteId })
      .then((value) => {
        if (active) setList(Array.isArray(value) ? value : [])
      })
      .catch((e) => {
        if (active) setError(reason(e))
      })
      .finally(() => {
        if (active) setBusy(false)
      })
    return () => {
      active = false
    }
  }, [session.provider, session.id, noteId])
  async function read(id: string) {
    setBusy(true)
    setConfirm(false)
    setError('')
    setPreview(null)
    try {
      const snapshot = await invoke('note-history', 'read', identity(session), { noteId, id })
      if (!('body' in snapshot) || !('ts' in snapshot)) throw Error('无效的历史快照。')
      setPreview(snapshot)
    } catch (e) {
      setError(reason(e))
    } finally {
      setBusy(false)
    }
  }
  async function restore() {
    if (readOnly || !preview) return
    setBusy(true)
    setError('')
    try {
      await onRestore(preview.id)
    } catch (e) {
      setError(reason(e))
      setConfirm(false)
      setBusy(false)
    }
  }
  return (
    <section
      id="note-history"
      className="note-history"
      aria-label="历史版本"
      aria-busy={busy}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy && !e.nativeEvent.isComposing) {
          e.stopPropagation()
          onClose()
        }
      }}
    >
      <div className="note-history-header">
        <strong>历史版本</strong>
        <Button variant="outline" size="sm" ref={close} type="button" onClick={onClose}>
          关闭
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!list && !error && <p role="status">正在读取历史版本…</p>}
      {list?.length === 0 && <p>暂无历史版本。</p>}
      {!!list?.length && (
        <ul>
          {list.map((row) => (
            <li key={row.id}>
              <button
                type="button"
                aria-pressed={preview?.id === row.id}
                disabled={busy}
                onClick={() => read(row.id)}
              >
                <span>
                  {new Date(row.ts).toLocaleString()} · {row.size.toLocaleString()} 字节
                </span>
                <small>{row.preview || '空白笔记'}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
      {preview && (
        <>
          <pre aria-label="历史版本预览">{preview.body || '空白笔记'}</pre>
          {!readOnly &&
            (confirm ? (
              <div className="note-history-header">
                <span>当前内容会先保存到历史。</span>
                <Button variant="outline" size="sm" type="button" disabled={busy} onClick={restore}>
                  确认恢复
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirm(false)}
                >
                  取消
                </Button>
              </div>
            ) : (
              <Button variant="outline" size="sm" type="button" disabled={busy} onClick={() => setConfirm(true)}>
                恢复此版本
              </Button>
            ))}
        </>
      )}
    </section>
  )
}

export function Notebook({
  session,
  tab,
  setTab,
  details,
  capture,
  focus,
  jump,
  autoSort,
  keyboardRequest,
  candidates,
  searchSessions,
  openSession,
  contentVisible,
  expandContent,
  showContent,
}: NotebookProps) {
  const key = session.key
  const [note, setNote] = useState<NoteDocument | null>(null)
  const [body, display] = useState('')
  const [otherDevices, showDevices] = useState<boolean>()
  const [editingEnabled, editing] = useState(() => localStorage.getItem('note.readMode') !== 'true')
  const [source, showSource] = useState(false)
  const [error, report] = useState('')
  const [saving, status] = useState(false)
  const remote = note?.remote
  const devicePanel = otherDevices ?? !!remote
  const readOnly = !!remote && (!remote.writable || !!error)
  const edit = editingEnabled && !readOnly
  const watch = !!remote || !!note?.shared
  const watchRef = useRef(false)
  watchRef.current = watch && tab === 'note'
  const [lastSort, rememberSort] = useState(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const historyButton = useRef<HTMLButtonElement>(null)
  const [dropped, setDropped] = useState<Partial<Identity> | null>(null)
  const [dragging, setDragging] = useState(false)
  const [width, resize] = useState(() => Number(localStorage.getItem('note.width')) || 360)
  const state = useRef<EditorState>({ alive: true, initialized: false, text: '', dirty: false })
  const input = useRef<NoteView>(null),
    file = useRef<HTMLInputElement>(null),
    panel = useRef<HTMLElement>(null)
  const dragDepth = useRef(0),
    tabButtons = useRef<Record<string, HTMLButtonElement | null>>({})
  const handledKeyboard = useRef<KeyboardRequest | null>(null)
  const focusAfterSwitch = useRef(false)
  useLayoutEffect(() => {
    if (!focusAfterSwitch.current) return
    focusAfterSwitch.current = false
    input.current?.focus()
  }, [edit])
  const viewScroll = useRef(0)
  const readCaret = useRef<{ key: string; body: string; at: number } | null>(null)
  const [caretStyle, showCaret] = useState<React.CSSProperties | null>(null)
  const [reload, retry] = useState(0)
  useEffect(() => rememberSort(null), [key])
  useEffect(() => {
    if (!keyboardRequest || handledKeyboard.current === keyboardRequest || !note || tab !== 'note') return
    let frame = 0,
      attempts = 0,
      cancelled = false
    if (keyboardRequest.action === 'edit') editing(true)
    const focusRequested = () => {
      if (cancelled) return
      const target =
        keyboardRequest.action === 'edit'
          ? input.current
          : document.querySelector<HTMLElement>('.notebook header [role="tab"][aria-selected="true"]')
      if (target) {
        handledKeyboard.current = keyboardRequest
        target.focus()
        return
      }
      if (++attempts < 90) frame = requestAnimationFrame(focusRequested)
    }
    frame = requestAnimationFrame(focusRequested)
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
    }
  }, [keyboardRequest, note, tab])
  useEffect(() => {
    const end = () => {
      dragDepth.current = 0
      setDragging(false)
    }
    window.addEventListener('dragend', end)
    return () => window.removeEventListener('dragend', end)
  }, [])
  function update(n: NoteDocument) {
    const s = state.current
    s.initialized = true
    s.rev = n.revision
    s.noteId = n.noteId
    s.text = n.body
    display(n.body)
    setNote(n)
    emitLocalNote({
      session,
      noteId: n.noteId,
      linkId: n.linkId,
      shared: !!(n.shared || n.remote),
      sessions: n.sessions,
      items: checklist(n.body || ''),
      body: n.body || '',
    })
  }
  function flush() {
    const s = state.current
    if (s.alive && (s.composing || input.current?.composing)) {
      clearTimeout(s.timer)
      s.timer = setTimeout(flush, 200)
      return
    }
    input.current?.commitNoteTable?.(s.alive)
    clearTimeout(s.timer)
    if (!s.dirty || s.writing || s.blocked) return
    const normalized = normalize(s.text)
    if (normalized !== s.text) {
      s.text = normalized
      if (s.alive) display(normalized)
    }
    s.writing = true
    const snapshot = s.text
    queue(key, async () => {
      try {
        const n = await call('save', session, { revision: s.rev, noteId: s.noteId, body: snapshot })
        s.rev = n.revision
        s.dirty = s.text !== snapshot
        if (!s.dirty) drafts.delete(key)
        if (s.alive) {
          setNote(n)
          status(s.dirty)
        }
        emitLocalNote({
          session,
          noteId: n.noteId,
          linkId: n.linkId,
          shared: !!(n.shared || n.remote),
          sessions: n.sessions,
          items: checklist(s.text || ''),
          body: s.text || '',
        })
        emitNotesRefresh()
      } catch (e) {
        s.blocked = true
        drafts.set(key, { body: s.text, rev: s.rev, noteId: s.noteId })
        if (s.alive) {
          report(reason(e))
          status(false)
        }
      } finally {
        s.writing = false
        if (s.dirty && !s.blocked) flush()
      }
    })
  }
  function change(text: string) {
    const s = state.current
    if (!s.initialized || readOnly || text === s.text) return
    s.text = text
    s.dirty = true
    if (s.blocked) drafts.set(key, { body: text, rev: s.rev, noteId: s.noteId })
    if (s.alive) {
      display(text)
      status(!s.blocked)
    }
    emitLocalNote({ session, noteId: s.noteId, linkId: note?.linkId, shared: !!(note?.shared || remote),
      sessions: note?.sessions, items: checklist(text), body: text })
    clearTimeout(s.timer)
    s.timer = setTimeout(flush, 260)
  }
  useLayoutEffect(() => {
    if (!note?.noteId) return
    const apply: TaskChange = (row, pos) => {
      const s = state.current
      const current = row.body !== undefined ? row.body === s.text : !s.dirty && row.revision === s.rev
      if (!current || s.blocked || s.composing) throw Error('笔记正在修改，请稍后重试。')
      const result = toggleTask(s.text, pos, autoSort)
      if (!result) throw Error('待办已变化，请刷新。')
      const view = input.current
      if (view && !view.state.readOnly && view.state.doc.toString() === s.text) {
        view.dispatch({
          changes: { from: result.from, to: result.to, insert: result.insert },
          userEvent: 'input.format.task',
        })
      } else {
        change(result.body)
      }
      flush()
    }
    taskEditors.set(note.noteId, apply)
    return () => {
      taskEditors.delete(note.noteId)
    }
  }, [note, autoSort, key])
  function closeHistory() {
    setHistoryOpen(false)
    historyButton.current?.focus()
  }
  async function restoreHistory(id: string) {
    if (!edit) return
    flush()
    await queue(key, () => {})
    const s = state.current
    if (s.dirty || s.writing || s.blocked) throw Error('请先处理未保存的笔记')
    await queue(key, async () => {
      s.writing = true
      try {
        const result = await invoke('note-history', 'restore', identity(session), {
          id,
          revision: s.rev,
          noteId: s.noteId,
        })
        if (!('revision' in result)) throw Error('无效的笔记版本。')
        if (s.alive) {
          update(result)
          closeHistory()
        }
      } finally {
        s.writing = false
      }
    })
  }
  function tableChanged() {
    const s = state.current
    if (s.alive && !s.blocked) status(true)
    clearTimeout(s.timer)
    s.timer = setTimeout(flush, 260)
  }
  useLayoutEffect(() => {
    const s = state.current
    s.alive = true
    let serial = 0
    let reading = false
    function read() {
      if (s.dirty || s.writing || reading || s.composing || input.current?.composing) return
      reading = true
      const version = ++serial
      queue(key, () => call('get', session))
        .then((n) => {
          if (!n || !s.alive || s.dirty || serial !== version || s.writing) return
          report('')
          if (s.initialized && s.noteId === n.noteId && s.rev === n.revision && !drafts.has(key)) {
            setNote(n)
            return
          }
          update(n)
          const draft = drafts.get(key)
          if (draft) {
            s.blocked = true
            s.dirty = true
            s.rev = draft.rev
            s.noteId = draft.noteId
            s.text = draft.body
            display(draft.body)
            report('上次保存未完成，已恢复本窗口草稿。')
          }
        })
        .catch((e) => {
          if (s.alive && !s.dirty && serial === version) report(reason(e))
        })
        .finally(() => { reading = false })
    }
    read()
    const timer = window.setInterval(() => {
      if (watchRef.current && !document.hidden && panel.current && !panel.current.hidden) read()
    }, 5000)
    const off = window.desk.on('notes-changed', (x) => {
      if ((x.sessions || [x]).some((s) => s.provider === session.provider && s.id === session.id)) read()
    })
    window.addEventListener('focus', read)
    window.addEventListener('pagehide', flush)
    return () => {
      window.clearInterval(timer)
      serial++
      s.alive = false
      off?.()
      if (s.dirty) change(normalize(s.text))
      flush()
      window.removeEventListener('focus', read)
      window.removeEventListener('pagehide', flush)
    }
  }, [key, reload])

  useEffect(() => {
    if (!capture || !note || state.current.last === capture) return
    state.current.last = capture
    change([state.current.text.trimEnd(), capture.text].filter(Boolean).join('\n\n') + '\n')
    requestAnimationFrame(() =>
      input.current?.scrollDOM?.scrollTo({ top: input.current.scrollDOM.scrollHeight, behavior: 'smooth' }),
    )
  }, [capture, note])
  useEffect(() => {
    if (!focus || focus.pos === undefined || !note || state.current.focus === focus || tab !== 'note') return
    const pos = focus.pos
    state.current.focus = focus
    requestAnimationFrame(() => {
      const root = input.current?.dom || panel.current
      const el =
        root?.querySelector('[data-note-task-item="' + (pos - 1) + '"]') ||
        root?.querySelector('[data-task="' + pos + '"]')
      if (!el) return
      el.scrollIntoView({ block: 'center' })
      el.querySelector('input')?.focus({ preventScroll: true })
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
        el.animate([{ background: 'var(--tint)' }, { background: 'transparent' }], { duration: 1400 })
    })
  }, [focus, note, tab])
  function insert(text: string, range?: number[] | null) {
    const current = state.current.text
    const [a, b] = range || [current.length, current.length]
    if (edit && input.current) {
      input.current.dispatch({
        changes: { from: a, to: b, insert: text },
        selection: { anchor: a + text.length },
        userEvent: 'input',
      })
      input.current.focus()
      return
    }
    change(current.slice(0, a) + text + current.slice(b))
    if (state.current.alive) {
      editing(true)
      requestAnimationFrame(() => {
        input.current?.dispatch({ selection: { anchor: a + text.length } })
        input.current?.focus()
      })
    }
  }
  async function attach(image?: File) {
    if (!image || !note) return
    if (remote) { report('请在源设备上添加图片'); return }
    const el = input.current,
      before = state.current.text
    const range = el ? [el.state.selection.main.from, el.state.selection.main.to] : null
    try {
      if (!/^image\/(png|webp|jpeg)$/.test(image.type) || image.size > 8388608)
        throw Error('请选择 8 MB 以内的 PNG、JPEG 或 WebP')
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result).split(',')[1])
        reader.onerror = () => reject(Error('图片读取失败'))
        reader.readAsDataURL(image)
      })
      const path = await call('image', session, { base64, ext: image.type.slice(6), noteId: state.current.noteId })
      if (!state.current.alive) return
      insert('\n![截图](' + path + ')\n', before === state.current.text ? range : null)
    } catch (e) {
      report(reason(e))
    }
  }
  const items = React.useMemo(() => checklist(body), [body])
  const { done, total, cancelled } = taskProgress(items)
  const assetScope = JSON.stringify([key, note?.noteId, note?.sessions?.map((s) => s.provider + ':' + s.id)])
  const imageMenu = useNoteImageMenu(session, JSON.stringify([assetScope, tab, edit, source]))
  function size(n: number) {
    const value = Math.max(278, Math.min(580, n))
    resize(value)
    localStorage.setItem('note.width', String(value))
  }
  async function review() {
    if (!note) return
    try {
      setNote(await call('review', session, { revision: note.revision, noteId: note.noteId }))
    } catch (e) {
      report(reason(e))
    }
  }
  function placeReadCaret(event: React.MouseEvent) {
    if (
      event.button !== 0 ||
      !(event.target instanceof Element) ||
      event.target.closest('button,input,select,a,[contenteditable]')
    )
      return
    const selection = window.getSelection()
    if (!selection?.isCollapsed) {
      showCaret(null)
      readCaret.current = null
      return
    }
    const range = document.caretRangeFromPoint?.(event.clientX, event.clientY)
    const node = range?.startContainer
    if (!node || !range) return
    const span = (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>('[data-note-from]')
    if (!span || !panel.current?.contains(span)) {
      readCaret.current = null
      showCaret(null)
      return
    }
    const part = document.createRange()
    part.selectNodeContents(span)
    part.setEnd(node, range.startOffset)
    const at = browserSourceOffset(state.current.text, span, part.toString().length)
    if (at === null) {
      readCaret.current = null
      showCaret(null)
      return
    }
    const box = range.getBoundingClientRect(),
      area = panel.current.getBoundingClientRect()
    readCaret.current = { key, body: state.current.text, at }
    showCaret({
      left: box.left - area.left + panel.current.scrollLeft,
      top: box.top - area.top + panel.current.scrollTop,
      height: box.height || 20,
    })
    panel.current.focus({ preventScroll: true })
  }
  function switchView(next: boolean, focusEditor = false) {
    if (readOnly) return
    flush()
    // Restore focus as part of the mode change. A later animation frame
    // could steal focus back after the user has moved to search.
    focusAfterSwitch.current = focusEditor
    editing(next)
    try {
      localStorage.setItem('note.readMode', next ? 'false' : 'true')
    } catch {}
  }
  function selectTab(next: string) {
    if (tab === 'note' && next !== 'note') {
      flush()
      setHistoryOpen(false)
    }
    setTab(next)
  }
  function tabKey(e: React.KeyboardEvent) {
    const tabs = ['note', 'links', 'details'],
      index = tabs.indexOf(tab)
    let next
    if (e.key === 'ArrowRight') next = tabs[(index + 1) % tabs.length]
    else if (e.key === 'ArrowLeft') next = tabs[(index + tabs.length - 1) % tabs.length]
    else if (e.key === 'Home') next = tabs[0]
    else if (e.key === 'End') next = tabs.at(-1)!
    else return
    e.preventDefault()
    selectTab(next)
    requestAnimationFrame(() => tabButtons.current[next]?.focus())
  }
  const isSessionDrag = isSessionDragEvent
  return (
    <aside
      className="notebook"
      hidden={!tab}
      style={{ '--note-width': width + 'px' }}
      aria-label="会话侧栏"
      onContextMenuCapture={imageMenu.open}
      onDragEnter={(e) => {
        if (isSessionDrag(e)) {
          e.preventDefault()
          dragDepth.current++
          showDevices(false)
          setDragging(true)
          if (tab !== 'links') selectTab('links')
        }
      }}
      onDragOver={(e) => {
        if (isSessionDrag(e)) {
          e.preventDefault()
          if (e.dataTransfer) e.dataTransfer.dropEffect = 'link'
        }
      }}
      onDragLeave={(e) => {
        if (isSessionDrag(e) && --dragDepth.current <= 0) {
          dragDepth.current = 0
          setDragging(false)
        }
      }}
      onDrop={(e) => {
        if (!isSessionDrag(e)) return
        e.preventDefault()
        dragDepth.current = 0
        setDragging(false)
        showDevices(false)
        const fallback = activeSessionDrag
        activeSessionDrag = null
        try {
          const text = e.dataTransfer?.getData(SESSION_DRAG_TYPE) || ''
          if (text) {
            if (text.length > 4096) throw Error()
            const value = JSON.parse(text)
            if (!value || typeof value !== 'object') throw Error()
            setDropped(value)
          } else if (fallback) {
            setDropped(fallback)
          } else {
            throw Error()
          }
        } catch {
          setDropped(fallback || {})
        }
      }}
      onKeyDownCapture={(e) => {
        if (
          historyOpen ||
          tab !== 'note' ||
          !(e.ctrlKey || e.metaKey) ||
          e.altKey ||
          e.repeat ||
          e.nativeEvent.isComposing ||
          e.nativeEvent.keyCode === 229
        )
          return
        if (e.key.toLowerCase() === 's') {
          e.preventDefault()
          e.stopPropagation()
          flush()
        }
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault()
          e.stopPropagation()
          switchView(!edit, true)
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
          if (tab === 'links') {
            selectTab('note')
            tabButtons.current.note?.focus()
          } else setTab('')
        }
      }}
    >
      <div
        className="note-resize"
        role="separator"
        aria-label="调整笔记宽度"
        hidden={!contentVisible}
        tabIndex={0}
        aria-orientation="vertical"
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) size(innerWidth - e.clientX)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') size(width + (e.key === 'ArrowLeft' ? 16 : -16))
        }}
      />
      <header>
        {!contentVisible && (
          <button
            ref={expandContent}
            className="show-session-content"
            title="展开会话内容"
            aria-label="展开会话内容"
            aria-controls="session-content"
            aria-expanded="false"
            onClick={showContent}
          >
            <PanelLeftOpen size={16} />
          </button>
        )}
        <div role="tablist" aria-label="会话侧栏" onKeyDown={tabKey}>
          <button
            id="note-tab-note"
            ref={(el) => {
              tabButtons.current.note = el
            }}
            role="tab"
            aria-selected={tab === 'note'}
            aria-controls="note-panel-note"
            tabIndex={tab === 'note' ? 0 : -1}
            onClick={() => selectTab('note')}
          >
            <NotebookPen size={15} />
            笔记{total > done && <b>{total - done}</b>}
          </button>
          <button
            id="note-tab-links"
            ref={(el) => {
              tabButtons.current.links = el
            }}
            role="tab"
            aria-selected={tab === 'links'}
            aria-controls="note-panel-links"
            tabIndex={tab === 'links' ? 0 : -1}
            onClick={() => selectTab('links')}
          >
            <Link2 size={14} />
            关联{note && note.sessions?.length > 1 && <b>{note.sessions.length}</b>}
          </button>
          <button
            id="note-tab-details"
            ref={(el) => {
              tabButtons.current.details = el
            }}
            role="tab"
            aria-selected={tab === 'details'}
            aria-controls="note-panel-details"
            tabIndex={tab === 'details' ? 0 : -1}
            onClick={() => selectTab('details')}
          >
            详情
          </button>
        </div>
        {!contentVisible && (
          <span className="notebook-session-title" title={session.title}>
            {session.title}
          </span>
        )}
        <button title="收起右栏" onClick={() => setTab('')}>
          <PanelRightClose size={16} />
        </button>
      </header>
      {error && (
        <div role="alert" className="note-error">
          {error}
          {state.current.blocked && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                state.current.blocked = false
                report('')
                flush()
              }}
            >
              重试
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              if (state.current.dirty) {
                const a = document.createElement('a')
                a.href = URL.createObjectURL(new Blob([body], { type: 'text/markdown' }))
                a.download = 'session-draft.md'
                a.click()
                setTimeout(() => URL.revokeObjectURL(a.href), 5000)
              }
              drafts.delete(key)
              state.current.initialized = false
              state.current.blocked = false
              state.current.dirty = false
              report('')
              retry((n) => n + 1)
            }}
          >
            {state.current.dirty ? '导出草稿后重新加载' : '重新加载'}
          </Button>
        </div>
      )}
      <section
        ref={panel}
        id="note-panel-note"
        role="tabpanel"
        aria-labelledby="note-tab-note"
        className="notebook-content"
        hidden={tab !== 'note'}
      >
        {note && (
          <>
            {note.shared && <div className="remote-origin"><NoteMarker id={note.linkId} /><span>已共享 · 在「关联」中管理设备权限</span></div>}
            {remote && <div className="remote-origin" title={remote.title}>
              <NoteMarker id={note.linkId} />
              <span>{remote.device} · {remote.title}</span><b>{error ? '待确认' : remote.writable ? '可编辑' : '只读'}</b>
            </div>}
            <div className="note-tools">
              <span className="note-task-summary" role="status">
                {total ? '已完成 ' + done + ' / ' + total : !cancelled && (edit ? '实时编辑' : '阅读模式')}
                {cancelled > 0 && (total ? ' · ' : '') + '已取消 ' + cancelled}
              </span>
              <input
                hidden
                ref={file}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => {
                  attach(e.target.files?.[0])
                  e.target.value = ''
                }}
              />
              {edit && !remote && (
                <Button variant="ghost" size="icon" title="添加图片" onClick={() => file.current?.click()}>
                  <ImagePlus size={16} />
                </Button>
              )}
              {edit && (
                <Button
                  variant="ghost"
                  size="icon"
                  title="添加待办"
                  onClick={() => insert((body && !body.endsWith('\n') ? '\n' : '') + '- [ ] ')}
                >
                  <ListPlus size={17} />
                </Button>
              )}
              {edit && (
                <Button variant="ghost" size="icon" title="保存（Ctrl+S）" aria-label="保存笔记" onClick={flush}>
                  <Save size={16} />
                </Button>
              )}
              {edit && (
                <Button
                  variant="ghost"
                  size="sm"
                  title={source ? '切换到实时预览' : '切换到 Markdown 源码'}
                  aria-pressed={source}
                  onClick={() => showSource(!source)}
                >
                  <Code2 size={15} />
                  {source ? '实时' : '源码'}
                </Button>
              )}
              {!remote && <Button
                variant="ghost"
                size="icon"
                ref={historyButton}
                type="button"
                title="历史版本"
                aria-label="历史版本"
                aria-expanded={historyOpen}
                aria-controls="note-history"
                onClick={() => {
                  if (historyOpen) closeHistory()
                  else {
                    flush()
                    setHistoryOpen(true)
                  }
                }}
              >
                <History size={16} />
              </Button>}
              {!readOnly && <Button
                variant="ghost"
                size="sm"
                title="阅读模式（只读，不可修改笔记或勾选待办）"
                aria-pressed={!edit}
                onClick={() => switchView(!edit, edit === false)}
              >
                {edit ? <FileText size={14} /> : <PencilLine size={14} />}
                {edit ? '阅读模式' : '退出阅读'}
              </Button>}
            </div>
            {historyOpen && !remote && (
              <NoteHistory
                key={note.noteId}
                session={session}
                noteId={note.noteId}
                readOnly={!edit}
                onRestore={restoreHistory}
                onClose={closeHistory}
              />
            )}
            {total > 0 && <progress aria-label="待办完成进度" value={done} max={total} />}
            <React.Suspense
              fallback={
                <div className="note-editor-loading" role="status">
                  正在打开笔记…
                </div>
              }
            >
              <NoteEditor
                key={assetScope}
                value={body}
                readValue={() => state.current.text}
                mode={source && edit ? 'source' : 'live'}
                readOnly={!edit}
                autoSort={autoSort}
                editorRef={input}
                onChange={change}
                onSave={flush}
                onBlur={flush}
                onImage={attach}
                onTableChange={tableChanged}
                onComposition={(active) => {
                  state.current.composing = active
                }}
                loadAsset={(src) => call('asset', session, { src })}
                onJump={(href, origin) => jump(href, origin ?? (note.meta?.provider ? note.meta : session))}
              />
            </React.Suspense>
            <footer>
              {saving ? (
                <>
                  <RefreshCw className="spin" size={12} />
                  正在保存
                </>
              ) : error ? (
                '请检查笔记'
              ) : !edit ? (
                '阅读模式（只读）'
              ) : remote ? (
                '已保存到 ' + remote.device
              ) : body ? (
                '已保存到本机'
              ) : (
                '仅保存在本机'
              )}
              {edit ? (
                <span>Ctrl + S 保存 · Ctrl + Enter 阅读 · F6 切换区域</span>
              ) : readOnly ? (
                <span>由源设备控制权限</span>
              ) : !remote && !items.length && body.trim() ? (
                <button disabled={note.reviewed || saving} onClick={review}>
                  <Check size={13} />
                  {note.reviewed ? '已阅' : '标记已阅'}
                </button>
              ) : (
                <span>Ctrl + Enter 退出阅读 · F6 切换区域</span>
              )}
            </footer>
          </>
        )}
      </section>
      {tab === 'links' && <div className="device-tabs">
        <button type="button" aria-pressed={!devicePanel} onClick={()=>showDevices(false)}>本机</button>
        <button type="button" aria-pressed={devicePanel} onClick={()=>showDevices(true)}>其他设备</button>
      </div>}
      {tab === 'links' && devicePanel ? (
        <DeviceNotes key={key} session={session} note={note}
          prepare={async () => {
            flush()
            await queue(key, () => {})
            if (state.current.dirty || state.current.writing || state.current.blocked || drafts.has(key))
              throw Error('请先处理未保存的草稿')
            return { revision: state.current.rev, noteId: state.current.noteId }
          }}
          onShared={(shared) => {
            setNote(prev => prev ? { ...prev, shared } : null)
            emitNotesRefresh()
          }}
          onChanged={(bound) => {
            state.current.initialized = false
            setNote(null)
            display('')
            report('')
            setDropped(null)
            showDevices(bound)
            setHistoryOpen(false)
            retry(n=>n+1)
            setTab('note')
            emitNotesRefresh()
          }}
        />
      ) : note ? (
        <NoteLinks
          {...{ session, note, candidates, searchSessions, openSession, dropped, dragging }}
          active={tab === 'links'}
          onChanged={() => retry(n => n + 1)}
          clearDrop={() => setDropped(null)}
          prepare={async () => {
            flush()
            await queue(key, () => {})
            if (state.current.dirty || state.current.writing || state.current.blocked)
              throw Error('请先完成或处理未保存的笔记')
            return { revision: state.current.rev, noteId: state.current.noteId }
          }}
        />
      ) : (
        <section
          id="note-panel-links"
          role="tabpanel"
          aria-labelledby="note-tab-links"
          hidden={tab !== 'links'}
          className="note-links"
        >
          {error ? '无法读取笔记' : '正在读取笔记…'}
        </section>
      )}
      <dl id="note-panel-details" role="tabpanel" aria-labelledby="note-tab-details" hidden={tab !== 'details'}>
        {details}
      </dl>
      {imageMenu.popup}
    </aside>
  )
}
