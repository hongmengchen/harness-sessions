import { Button, Switch, Input } from './hd/controls'
import { isPending } from '../electron/note-markdown.mjs'
import type {
  OverviewProvidersItem,
  NoteMember,
  Pin,
  Session as RecordSession,
  SessionPage,
} from '../v2/api/client'
import type { Result } from '../v2/api'
import type { Group } from './session-tree'
import type {
  Catalog,
  Cursors,
  Focus,
  Hook,
  Identity,
  KeyboardRequest,
  LinkProps,
  Page,
  Session,
  Source,
  View,
} from './types'
type RowProps = {
  session: Session
  selected: Session | null
  selectSession: (key: string) => void
  project?: string
  onContextMenu?: (session: Session, x: number, y: number) => void
}
type ReaderProps = LinkProps & {
  session: Session
  finalOnly: boolean
  onModeChange: (mode: boolean) => void
  focus: Focus | null
  revision: number
  autoSort: boolean
  showContentByDefault: boolean
  openRevision: number
  openSource: (origin: Identity, href: string) => void
  sourceRequest: Source | null
  clearSourceRequest: (request: Source) => void
}
import { invoke } from '../v2/api'
import { ReadingList, ProjectedReadingList } from './hd/list'
import { projectItems, projectRows, visibleKey, itemKey, type ProjectRow, type ProjectItem } from './project-rows'
import { onPageVisibility, watchRead } from './hd/reads'
import React, { lazy, Suspense, useLayoutEffect, useEffect, useMemo, useRef, useState } from 'react'
import {
  CirclePause,
  Archive,
  ArchiveRestore,
  Eye,
  EyeOff,
  Trash2,
  Clock3,
  Folders,
  BarChart3,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  GitBranch,
  RefreshCw,
  Search,
  Settings2,
} from 'lucide-react'
import {
  Notebook,
  Markers,
  NoteResults,
  SESSION_DRAG_TYPE,
  isSessionDragEvent,
  setSessionDrag,
  useNotebooks,
} from './notebook.tsx'
import { pinnedNoteSessions } from './note-pins.mts'
import { shortNoteId } from './note-marker'
import { NotebookPen, Link2, ListChecks, SquareTerminal, Ellipsis, PanelLeftClose, PanelRight } from 'lucide-react'
import brand from '../assets/icon.svg'
import './harness-history.css'

import { workspaceKey, shortWorkspace, projectGroups, sideTree, relativeTime, mergeSessions } from './session-tree'
import { api, ipcMessage } from './api.ts'
import { SessionOverview } from './session-overview.tsx'
import codex from '../assets/agents/codex.png'
import claude from '../assets/agents/claude.png'
import antigravity from '../assets/agents/antigravity.png'

const logos: Record<string, string> = { codex, claude, antigravity }
function AgentLogo({ id, name = '', unavailable = false }: { id: string; name?: string; unavailable?: boolean }) {
  return (
    <img className="agent-logo" src={logos[id]} alt={name} data-provider={id} data-unavailable={unavailable} />
  )
}
const Transcript = lazy(() => import('./session-transcript.tsx'))
const liveLabels: Record<string, string> = {
  working: '处理中',
  waiting: '等待操作',
  idle: '空闲',
  done: '本轮已完成',
  failed: '报错',
  stopped: '已停止',
  unknown: '实时状态未知',
}
const turnLabels: Record<string, string> = {
  completed: '最近一轮已完成',
  failed: '最近一轮有错误',
  stopped: '最近一轮已停止',
  interrupted: '历史记录未确认结束',
  inProgress: '最近一轮有进行中记录',
}
const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' })

function notePinValue(value: Pin | null) {
  return {
    enabled: value?.enabled === true,
    pendingOnly: value?.pendingOnly === true,
    onePerNote: value?.onePerNote === true,
  }
}

function CopyRef({ value, label = value }: { value: string; label?: string }) {
  const [feedback, setFeedback] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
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

  return (
    <span className="session-ref">
      <button
        type="button"
        className="session-ref-value"
        onClick={copy}
        title={`点击复制 ${value}`}
        aria-label={`复制 ${value}`}
      >
        <code>{label}</code>
      </button>
      <span className="session-copy-feedback" role="status">
        {feedback}
      </span>
    </span>
  )
}

function AgentHooks({ agent }: { agent: string }) {
  const claude = agent === 'claude'
  const method: Hook =
    agent === 'claude' ? 'claude-hooks' : agent === 'antigravity' ? 'antigravity-hooks' : 'codex-hooks'
  const hint =
    agent === 'antigravity'
      ? '请在 Antigravity /hooks 中核对，需支持主会话 Stop 事件。'
      : claude
        ? '请在 Claude Code 的 /hooks 核对，重新打开会话后生效。'
        : '请在 Codex 的「钩子」或 /hooks 中审核。'
  const [present, setPresent] = useState<boolean | null>(null)
  const [foreign, setForeign] = useState(false)
  const [pending, setPending] = useState(false)
  const [note, setNote] = useState('')
  useEffect(() => {
    let loading = false,
      closed = false
    async function refresh() {
      if (loading || closed) return
      loading = true
      try {
        const r = await invoke(method, 'status')
        if (!closed) {
          setPresent(!!r?.present)
          setForeign(!!r?.foreign)
          setNote(r?.note || (r?.present ? hint : '仅记录状态，不保存正文或自动审批。'))
        }
      } catch {
        if (!closed) setNote('无法读取 Hook 配置，请检查文件或更新会话插件。')
      } finally {
        loading = false
      }
    }
    refresh()
    const off = window.desk.on(method, (r) => {
      setForeign(!!r.foreign)
      setPresent(r.present)
      setNote(r.present ? hint : '已移除配置，请重新打开会话。')
    })
    window.addEventListener('focus', refresh)
    return () => {
      closed = true
      off?.()
      window.removeEventListener('focus', refresh)
    }
  }, [])
  async function toggle() {
    setPending(true)
    try {
      const result = await invoke(method, present ? 'remove' : 'install')
      setPresent(result.present)
    } catch (error) {
      setNote(ipcMessage(error))
    } finally {
      setPending(false)
    }
  }
  return (
    <div className="codex-hooks">
      <Button
        variant="outline"
        size="sm"
        disabled={foreign || pending || present === null}
        onClick={toggle}
        title="只记录状态，不保存正文或自动审批"
      >
        {foreign ? '由其他版本管理' : pending ? '正在核对…' : present ? '移除状态 Hook' : '安装状态 Hook'}
      </Button>
      {note && <span role="status">{note}</span>}
    </div>
  )
}

function SessionReader({
  session,
  finalOnly,
  onModeChange,
  focus,
  revision,
  autoSort,
  showContentByDefault,
  openRevision,
  candidates,
  searchSessions,
  openSession,
  openSource,
  sourceRequest,
  clearSourceRequest,
}: ReaderProps) {
  const [guide, setGuide] = useState(false)
  const [changing, setChanging] = useState(false)
  const [issue, setIssue] = useState('')
  async function change(action: string) {
    setChanging(true)
    setIssue('')
    try {
      await api.change(session, action)
    } catch (error) {
      setIssue(ipcMessage(error))
    } finally {
      setChanging(false)
    }
  }
  const [linkError, setLinkError] = useState('')
  const [observed, setObserved] = useState<Awaited<ReturnType<typeof api.inspect>> | null>(null)
  const [changed, setChanged] = useState(false)
  const [lastActivity, setLastActivity] = useState(0)
  const [transcriptVersion, setTranscriptVersion] = useState(0)
  const [inspectionFailed, setInspectionFailed] = useState(false)

  useEffect(() => {
    if (session.orphan) return
    let revision: string | null = null
    return watchRead({
      key: ['harness-sessions', 'inspect', session.provider, session.id],
      interval: 6000,
      read: () => api.inspect(session.provider, session.id),
      result: (state) => {
        if (state.revision && revision && state.revision !== revision) {
          setChanged(true)
          setLastActivity(Date.now())
        }
        if (state.revision) revision = state.revision
        setInspectionFailed(false)
        setObserved(state)
      },
      error: () => setInspectionFailed(true),
    }).stop
  }, [session.provider, session.id, session.orphan])

  const process = observed?.process
  const worktree = observed?.worktree
  const recorded = observed?.recordedBranch || session.recordedBranch
  const currentRef = worktree?.branch || worktree?.commit
  const ref = currentRef || recorded
  const shortRef = worktree?.commit && !worktree.branch ? worktree.commit.slice(0, 12) : ref
  const worktreeLabel = ref && !currentRef ? '会话记录分支' : worktree?.linked ? 'Git worktree' : 'Git 主工作树'
  const updating = observed && Date.now() - lastActivity < 15000
  const [contentVisible, setContentVisible] = useState(showContentByDefault)
  const [contentVisited, setContentVisited] = useState(showContentByDefault)
  const [tab, showTab] = useState(() =>
    showContentByDefault
      ? (localStorage.getItem('notes.tab') ?? (innerWidth > 1180 ? 'note' : ''))
      : localStorage.getItem('notes.tab') || 'note',
  )
  const [capture, setCapture] = useState<{ text: string } | null>(null)
  const [keyboardRequest, setKeyboardRequest] = useState<KeyboardRequest | null>(null)
  const [source, locate] = useState<{ href: string } | null>(null)
  const markers = React.useContext(Markers)
  const buttons = useRef<HTMLDetailsElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const reader = useRef<HTMLDivElement>(null)
  const collapseContent = useRef<HTMLButtonElement>(null)
  const expandContent = useRef<HTMLButtonElement>(null)
  const contentScroll = useRef<number | null>(null)
  const contentVisibleRef = useRef(contentVisible)
  contentVisibleRef.current = contentVisible
  function rememberContentPosition() {
    const viewport = reader.current?.querySelector<HTMLElement>('.session-reader-scroll')
    if (viewport?.getClientRects().length) contentScroll.current = viewport.scrollTop
  }
  function restoreContentPosition() {
    if (contentScroll.current === null) return
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const viewport = reader.current?.querySelector<HTMLElement>('.session-reader-scroll')
        if (viewport?.getClientRects().length && contentScroll.current !== null) {
          viewport.scrollTop = contentScroll.current
          contentScroll.current = null
        }
      }),
    )
  }
  function revealContent(focusToggle = false) {
    setContentVisited(true)
    setContentVisible(true)
    if ((document.querySelector<HTMLElement>('.reader-layout')?.clientWidth ?? Infinity) < 830) showTab('')
    restoreContentPosition()
    if (focusToggle) requestAnimationFrame(() => collapseContent.current?.focus())
  }
  function hideContent() {
    rememberContentPosition()
    showTab((previous) => previous || 'note')
    setContentVisible(false)
    requestAnimationFrame(() => expandContent.current?.focus())
  }
  function setTab(next: string) {
    if (!next && !contentVisibleRef.current) revealContent()
    showTab(next)
    localStorage.setItem('notes.tab', next)
    if (!next) requestAnimationFrame(() => toggle.current?.focus())
  }
  useEffect(() => {
    setContentVisible(showContentByDefault)
    if (showContentByDefault) {
      if (!contentVisibleRef.current && (reader.current?.parentElement?.clientWidth ?? Infinity) < 830) showTab('')
      setContentVisited(true)
      restoreContentPosition()
    } else {
      rememberContentPosition()
      showTab((previous) => previous || 'note')
    }
  }, [showContentByDefault, openRevision])
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.isComposing || event.repeat || event.altKey) return
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest?.('dialog[open],[role="dialog"],[role="menu"]')) return
      if (event.key === 'F6' && !event.ctrlKey && !event.metaKey) {
        event.preventDefault()
        const active = document.activeElement
        const current = active?.closest?.('.notebook') ? 2 : active?.closest?.('.session-reader') ? 1 : 0
        const next = (current + (event.shiftKey ? -1 : 1) + 3) % 3
        if (next === 0) document.querySelector<HTMLElement>('.session-search input')?.focus()
        else if (next === 1) {
          revealContent()
          requestAnimationFrame(() =>
            (
              reader.current?.querySelector<HTMLElement>('.session-reader-scroll[tabindex]') || reader.current
            )?.focus(),
          )
        } else {
          setTab('note')
          setKeyboardRequest((previous) => ({ action: 'focus', id: (previous?.id || 0) + 1 }))
        }
        return
      }
      if (
        event.key === 'Enter' &&
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !target?.closest?.('.notebook') &&
        !target?.closest?.('input,textarea,select,[contenteditable="true"]')
      ) {
        event.preventDefault()
        setTab('note')
        setKeyboardRequest((previous) => ({ action: 'edit', id: (previous?.id || 0) + 1 }))
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])
  useEffect(() => {
    if (focus?.key === session.key) showTab('note')
  }, [focus, session.key])
  function excerpt(text: string) {
    showTab('note')
    setCapture({ text })
  }
  function jump(href: string, origin?: Identity) {
    if (origin && (origin.provider !== session.provider || origin.id !== session.id))
      return openSource(origin, href)
    revealContent()
    const mode = href.startsWith('#source-f-')
    if (mode !== finalOnly) onModeChange(mode)
    if ((document.querySelector<HTMLElement>('.reader-layout')?.clientWidth ?? Infinity) < 830) showTab('')
    locate({ href })
  }
  useEffect(() => {
    if (sourceRequest?.key === session.key) {
      jump(sourceRequest.href)
      clearSourceRequest(sourceRequest)
    }
  }, [sourceRequest])
  const details = (
    <>
      <dt>来源</dt>
      <dd>{session.providerName}</dd>
      <dt>状态</dt>
      <dd>{liveLabels[observed?.live || 'unknown'] || '未知'}</dd>
      {Number.isFinite(session.updatedAt) && session.updatedAt > 0 && session.updatedAt <= 8640000000000000 && (
        <>
          <dt>最近更新</dt>
          <dd>{dateFormat.format(session.updatedAt)}</dd>
        </>
      )}
      {ref && (
        <>
          <dt>{worktreeLabel}</dt>
          <dd>
            <CopyRef value={ref} />
          </dd>
        </>
      )}

      <dt>会话 ID</dt>
      <dd>
        <CopyRef value={session.id} />
      </dd>
      <dt>会话目录</dt>
      <dd>{session.workspace || '未知工作目录'}</dd>
      {worktree && (
        <>
          <dt>工作树</dt>
          <dd>{worktree.root}</dd>
        </>
      )}
      {recorded && recorded !== worktree?.branch && ref !== recorded && (
        <>
          <dt>会话记录分支</dt>
          <dd>
            <CopyRef key={recorded} value={recorded} />
          </dd>
        </>
      )}
      {observed?.turn && turnLabels[observed.turn] && (
        <>
          <dt>最近一轮</dt>
          <dd>{turnLabels[observed.turn]}</dd>
        </>
      )}
      {process && (
        <>
          <dt>进程</dt>
          <dd>
            {process.kind === 'background' ? '后台会话' : '交互会话'} · {process.alive ? '运行中' : '未运行'}
            {process.waitingFor && ` · ${process.waitingFor}`}
          </dd>
        </>
      )}
    </>
  )
  return (
    <div className="reader-layout" data-content-visible={contentVisible}>
      <section
        ref={reader}
        id="session-content"
        className="session-reader"
        aria-label="会话内容"
        tabIndex={-1}
        hidden={!contentVisible}
      >
        <div className="session-reader-heading">
          <div className="session-reader-title">
            <AgentLogo id={session.provider} name={session.providerName} />
            <h2 title={session.title}>{session.title}</h2>
            <span className="session-live" data-status={observed?.live}>
              <i className="dot" />
              {session.orphan
                ? '仅笔记'
                : liveLabels[observed?.live || 'unknown'] || (inspectionFailed ? '状态暂不可用' : '读取中…')}
            </span>
            <div className="reader-actions">
              {window.desk.route && !session.archived && session.canResume !== false && (
                <Button
                  variant="outline"
                  size="sm"
                  className="resume"
                  title="终端继续"
                  onClick={() =>
                    window.desk
                      .route?.('resume', { agent: session.provider, id: session.id, project: session.workspace })
                      .catch((e) => setLinkError(ipcMessage(e)))
                  }
                >
                  <SquareTerminal size={15} />
                  <span>终端继续</span>
                </Button>
              )}
              <details
                ref={buttons}
                onBlur={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') if (buttons.current) buttons.current.open = false
                }}
              >
                <summary title="更多操作" aria-label="更多操作">
                  <Ellipsis size={18} />
                </summary>
                <div
                  className="session-reader-controls"
                  onClick={() => {
                    if (buttons.current) buttons.current.open = false
                  }}
                >
                  {(worktree?.root || session.workspace) && (
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          invoke('open-project', worktree?.root || session.workspace, 'files').catch((e) =>
                            setLinkError(ipcMessage(e)),
                          )
                        }
                      >
                        在文件管理器中打开
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          invoke('open-project', worktree?.root || session.workspace, 'terminal').catch((e) =>
                            setLinkError(ipcMessage(e)),
                          )
                        }
                      >
                        在终端中打开
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          invoke('open-project', worktree?.root || session.workspace, 'vscode').catch((e) =>
                            setLinkError(ipcMessage(e)),
                          )
                        }
                      >
                        在 VS Code 中打开
                      </Button>
                    </>
                  )}
                  {!session.orphan && window.desk.linked && session.workspace && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        window.desk
                          .linked?.('review', { agent: session.provider, id: session.id })
                          .catch((e) => setLinkError(ipcMessage(e)))
                      }
                    >
                      关联审查
                    </Button>
                  )}
                  {session.orphan ? (
                    <span>仅保留笔记</span>
                  ) : session.provider === 'antigravity' ? (
                    <button className="session-updated" aria-expanded={guide} onClick={() => setGuide(!guide)}>
                      如何删除
                    </button>
                  ) : (
                    <>
                      <button
                        className="session-updated"
                        disabled={changing}
                        onClick={() => change(session.archived ? 'unarchive' : 'archive')}
                      >
                        {session.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
                        {changing ? '核对中…' : session.archived ? '恢复' : '归档'}
                      </button>
                      {session.archived && (
                        <button
                          className="session-updated session-delete"
                          disabled={changing}
                          onClick={() => change('delete')}
                        >
                          <Trash2 size={14} />
                          永久删除
                        </button>
                      )}
                    </>
                  )}
                </div>
              </details>
              <button
                ref={collapseContent}
                title="收起会话内容"
                aria-label="收起会话内容"
                aria-controls="session-content"
                aria-expanded={contentVisible}
                onClick={hideContent}
              >
                <PanelLeftClose size={16} />
              </button>
              <button
                ref={toggle}
                title="笔记与详情"
                aria-description="F6 切换区域，Ctrl+Enter 编辑笔记"
                aria-expanded={!!tab}
                onDragOver={(e) => {
                  if (isSessionDragEvent(e)) {
                    e.preventDefault()
                    if (!tab) setTab('links')
                  }
                }}
                onClick={() => setTab(tab ? '' : 'note')}
              >
                <PanelRight size={16} />
                {!!markers[session.key]?.count && <b>{markers[session.key].count}</b>}
              </button>
            </div>
          </div>
          <div className="session-reader-context">
            <div className="session-view-options" role="group" aria-label="会话消息范围">
              <button type="button" aria-pressed={finalOnly} onClick={() => onModeChange(true)}>
                最终消息
              </button>
              <button type="button" aria-pressed={!finalOnly} onClick={() => onModeChange(false)}>
                完整记录
              </button>
            </div>
            {changed && (
              <button
                className="session-updated"
                title={updating ? '历史记录有更新' : undefined}
                onClick={() => {
                  setChanged(false)
                  setTranscriptVersion((value) => value + 1)
                }}
              >
                <RefreshCw size={13} />
                查看新增记录
              </button>
            )}

            {window.desk.route && session.workspace && (
              <button
                className="branch-link"
                title="在分支工具中打开"
                onClick={() =>
                  window.desk
                    .route?.('git', { project: worktree?.root || session.workspace })
                    .catch((e) => setLinkError(ipcMessage(e)))
                }
              >
                <GitBranch size={15} />
                {!ref && 'Git'}
              </button>
            )}
            {ref && <CopyRef value={ref} label={shortRef} />}
          </div>
          {linkError && <small role="alert">{linkError}</small>}
          {guide && (
            <div className="session-delete-guide">
              Antigravity 未提供可核实的会话恢复接口。请在原应用核对完整 ID 后操作，删除会影响关联子会话。
              <div>
                <CopyRef value={session.id} />
              </div>
              {session.canResume && (
                <div>
                  在终端中预览影响范围，命令不会删除数据。
                  <code>agy conversations clean --dry-run {session.id}</code>
                </div>
              )}
            </div>
          )}
          {issue && (
            <p className="session-empty error" role="alert">
              {issue}
            </p>
          )}
        </div>
        {session.orphan ? (
          <p className="session-reader-notice">当前列表没有原会话，仍可查看及编辑笔记。</p>
        ) : session.summaryOnly ? (
          <p className="session-reader-notice">仅找到 Antigravity 会话摘要，当前设备没有可读的本地对话记录。</p>
        ) : (
          contentVisited && (
            <Suspense
              fallback={
                <div className="session-reader-scroll" aria-busy="true">
                  <p className="session-reader-notice" role="status">
                    正在读取会话内容…
                  </p>
                </div>
              }
            >
              <Transcript
                key={`${finalOnly}:${transcriptVersion}:${revision}`}
                excerpt={excerpt}
                source={source}
                clearSource={() => locate(null)}
                finalOnly={finalOnly}
                provider={session.provider}
                id={session.id}
              />
            </Suspense>
          )
        )}
      </section>
      <Notebook
        {...{
          session,
          tab,
          setTab,
          details,
          capture,
          jump,
          autoSort,
          keyboardRequest,
          candidates,
          searchSessions,
          openSession,
          contentVisible,
          expandContent,
        }}
        showContent={() => revealContent(true)}
        focus={focus?.key === session.key ? focus : null}
      />
    </div>
  )
}

function SessionTree({
  session,
  childrenById,
  selected,
  selectSession,
  project,
  onContextMenu,
}: RowProps & { childrenById: Map<string, Session[]> }) {
  const children = childrenById.get(session.key) || []
  const [open, setOpen] = useState(true)
  useEffect(() => {
    if (children.some((child) => child.key === selected?.key)) setOpen(true)
  }, [selected?.key])
  return (
    <div className="session-tree">
      <div className="session-tree-line">
        {children.length > 0 && (
          <button
            className="session-tree-toggle"
            aria-label={(open ? '折叠' : '展开') + '关联会话：' + session.title}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </button>
        )}
        <SessionRow
          session={session}
          selected={selected}
          selectSession={selectSession}
          project={project}
          onContextMenu={onContextMenu}
        />
      </div>
      {open && children.length > 0 && (
        <div className="session-children" aria-label="关联会话">
          {children.map((child) => (
            <SessionTree
              key={child.key}
              session={child}
              childrenById={childrenById}
              selected={selected}
              selectSession={selectSession}
              onContextMenu={onContextMenu}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function ProjectList({
  groups,
  opened,
  setOpened,
  selected,
  selectSession,
  onContextMenu,
  searching,
  reveal,
}: Omit<RowProps, 'session'> & {
  groups: Group[]
  opened: Record<string, boolean>
  setOpened: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
  searching: boolean
  reveal?: ReadonlySet<string>
}) {
  const [limits, setLimits] = useState<Record<string, number>>({})
  const [directoriesOpen, setDirectoriesOpen] = useState<boolean>()
  const items = useMemo(() => projectItems(groups), [groups])
  const project = React.useCallback(
    (source: readonly ProjectItem[]) =>
      projectRows(source, {
        opened,
        limits,
        selected: selected?.key,
        searching,
        directoriesOpen,
      }),
    [opened, limits, selected?.key, searching, directoriesOpen],
  )
  function render(row: ProjectRow) {
    switch (row.kind) {
      case 'directories':
        return (
          <button
            type="button"
            className="session-project session-directories"
            aria-expanded={row.expanded}
            onClick={() => setDirectoriesOpen(!row.expanded)}
          >
            {row.expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}其他工作目录{' '}
            <small>{row.count}</small>
          </button>
        )
      case 'heading': {
        const { group, expanded, id } = row
        return (
          <button
            type="button"
            className="session-project"
            aria-expanded={expanded}
            onClick={() => setOpened((prev) => ({ ...prev, [id]: !expanded }))}
            title={group.roots.join('\n') || group.name}
          >
            {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            {expanded ? <FolderOpen size={16} /> : <Folder size={16} />}
            <strong>{group.name}</strong>
            <small>{group.sessions.length}</small>
          </button>
        )
      }
      case 'session':
        return (
          <SessionTree
            session={row.session}
            childrenById={row.children}
            selected={selected}
            selectSession={selectSession}
            onContextMenu={onContextMenu}
          />
        )
      case 'empty':
        return <p className="session-group-empty">暂无本地会话</p>
      case 'more':
        return (
          <button
            type="button"
            className="session-expand"
            onClick={() => setLimits((prev) => ({ ...prev, [row.id]: row.visible + 25 }))}
          >
            展开更多 · 还有 {row.remaining} 条
          </button>
        )
    }
  }
  return (
    <section className="session-projects" aria-label="项目">
      <ProjectedReadingList
        rows={items}
        rowKey={itemKey}
        project={project}
        visibleKey={visibleKey}
        selected={selected?.key}
        reveal={reveal}
        scrollParent=".session-list-scroll"
        estimate={39}
      >
        {(row) => <div className={'session-group session-group-' + row.kind}>{render(row)}</div>}
      </ProjectedReadingList>
    </section>
  )
}

const TimeContext = React.createContext(0)
function SessionRow({ session, selected, selectSession, project, onContextMenu }: RowProps) {
  const marker = React.useContext(Markers)[session.key]
  const [dragging, setDragging] = useState(false)
  const now = React.useContext(TimeContext)
  const time =
    Number.isFinite(session.updatedAt) && session.updatedAt > 0 && session.updatedAt <= 8640000000000000
      ? dateFormat.format(session.updatedAt)
      : ''
  const relation = session.parentId ? (session.relationKind === 'child' ? '子会话' : '侧边聊天') : ''
  const modelLabel =
    typeof session.model === 'string' && session.model.trim() ? session.model.trim().split('/').pop() : ''
  const subtitle = [session.hiddenReason, project, modelLabel].filter((value) => !!value).join(' · ')
  const info = [
    session.providerName,
    modelLabel && `模型: ${session.model}`,
    relation,
    time,
    session.archived && '已归档',
  ]
    .filter((value) => !!value)
    .join(' · ')
  const shared = marker?.shared || marker?.sessions.length > 1
  const noteLabel =
    marker &&
    [
      marker.referenceOnly ? '远程关联笔记' : shared
        ? '共享笔记：' +
          marker.sessions
            .slice(0, 3)
            .map((s) => s.title || '未命名会话')
            .join('、') +
          (marker.sessions.length > 3 ? '等 ' + marker.sessions.length + ' 个会话' : '')
        : '有笔记',
      shared && shortNoteId(marker.linkId),
      !marker.referenceOnly && (marker.count ? marker.count + ' 项待办' : '无未完成待办'),
    ].filter(Boolean).join(' · ')
  return (
    <button
      className={'session-row' + (dragging ? ' is-dragging' : '')}
      draggable
      onDragStart={(e) => {
        const payload = { provider: session.provider, id: session.id }
        setSessionDrag(payload)
        e.dataTransfer.effectAllowed = 'link'
        e.dataTransfer.setData(SESSION_DRAG_TYPE, JSON.stringify(payload))
        // Only the in-app identity is needed. Do not expose titles to other drop targets.
        setDragging(true)
      }}
      onDragEnd={() => {
        setSessionDrag(null)
        setDragging(false)
      }}
      onContextMenu={
        onContextMenu
          ? (e) => {
              e.preventDefault()
              onContextMenu(session, e.clientX, e.clientY)
            }
          : undefined
      }
      aria-current={selected?.key === session.key ? 'true' : undefined}
      onClick={() => selectSession(session.key)}
      title={`${session.title}\n${info}\n可拖至右侧关联笔记`}
    >
      <AgentLogo id={session.provider} name={session.providerName} />
      <span className="session-subject">
        <strong>{session.title}</strong>
        {subtitle && <small title={session.model || project}>{subtitle}</small>}
      </span>
      {marker && (
        <span className="note-badge" style={{ '--note-hue': marker.hue }} aria-label={noteLabel} title={noteLabel}>
          {shared && <Link2 size={11} aria-hidden="true" />}
          {marker.count ? (
            <b className="task-count" aria-hidden="true">
              {marker.count}
            </b>
          ) : (
            <NotebookPen size={12} aria-hidden="true" />
          )}
        </span>
      )}
      {session.hook?.live === 'waiting' && (
        <CirclePause size={14} color="var(--gold)" aria-label="等待审批或回复" />
      )}
      {session.hook?.live === 'working' && <RefreshCw className="spin" size={12} aria-label="处理中" />}
      {relation && (
        <small className="session-side-label" title={relation}>
          {session.relationKind === 'child' ? '子会话' : '侧聊'}
        </small>
      )}
      {session.summaryOnly && <small>摘要</small>}
      {session.archived && <Archive size={13} aria-label="已归档" />}
      <time title={time || '更新时间未知'} dateTime={time ? new Date(session.updatedAt).toISOString() : undefined}>
        {time ? relativeTime(session.updatedAt, now) : '—'}
      </time>
    </button>
  )
}

async function fetchPages(providers: Page[], query: string, firstSearch = false) {
  return Promise.all(
    providers.map(async (provider) => {
      const startSearch = firstSearch || provider.retrySearch
      try {
        const result = await api.more(
          provider.id,
          startSearch && !provider.indexed ? null : provider.cursor,
          query,
        )
        return {
          ...provider,
          ...result,
          sessions: mergeSessions(startSearch ? [] : provider.sessions, result.sessions),
          pageError: '',
          retrySearch: false,
        }
      } catch (error) {
        return {
          ...provider,
          sessions: startSearch ? [] : provider.sessions,
          pageError: ipcMessage(error),
          retrySearch: startSearch,
        }
      }
    }),
  )
}

export function HarnessHistory() {
  const [focus, focusNote] = useState<Focus | null>(null)
  const [sourceRequest, setSourceRequest] = useState<Source | null>(null)
  const [todo, setTodo] = useState(false)
  const [overview, setOverview] = useState(false)
  const [allNotes, setAllNotes] = useState(false)
  const [fallback, setFallback] = useState<Session | null>(null)
  const [archived, setArchived] = useState(false)
  const [hiddenView, setHiddenView] = useState(false)
  const [hiddenKeys, setHiddenKeys] = useState(() => new Set<string>())
  const [autoHide, setAutoHide] = useState<Result<'auto-hide'> | null>(null)
  const [logLevel, setLogLevel] = useState<string | null>(null)
  const [diagnosticsStatus, setDiagnosticsStatus] = useState('')
  function hiddenReason(session: Session) {
    const reasons = []
    if (hiddenKeys.has(session.key)) reasons.push('手动隐藏')
    if (autoHide?.subSessions && (session.parentId || session.attachedToThreadId)) reasons.push('子会话')
    if (autoHide?.empty && session.empty === true) reasons.push('空会话')
    return reasons.join(' · ')
  }
  async function changeAutoHide(key: keyof Result<'auto-hide'>, value: boolean) {
    setSettingBusy(true)
    setSettingError('')
    try {
      setAutoHide(await invoke('auto-hide', { ...autoHide, [key]: value }))
    } catch (e) {
      setSettingError(ipcMessage(e))
    } finally {
      setSettingBusy(false)
    }
  }
  async function changeLogLevel(value: string) {
    setSettingBusy(true)
    setSettingError('')
    try {
      setLogLevel(await invoke('log-level', value))
    } catch (e) {
      setSettingError(ipcMessage(e))
    } finally {
      setSettingBusy(false)
    }
  }
  async function copyDiagnostics() {
    setSettingBusy(true)
    setSettingError('')
    setDiagnosticsStatus('')
    try {
      const data = await invoke('diagnostics')
      await api.copyRef(JSON.stringify(data, null, 2))
      setDiagnosticsStatus('诊断信息已复制')
    } catch (e) {
      setSettingError(ipcMessage(e))
    } finally {
      setSettingBusy(false)
    }
  }
  const [contextMenu, setContextMenu] = useState<{ session: Session; x: number; y: number } | null>(null)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    let active = true
    invoke('hidden-sessions')
      .then((list) => {
        if (active && Array.isArray(list)) setHiddenKeys(new Set(list))
      })
      .catch(() => {})
    invoke('auto-hide')
      .then((value) => {
        if (active) setAutoHide(value)
      })
      .catch(() => {})
    invoke('log-level')
      .then((value) => {
        if (active) setLogLevel(value)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [])
  useEffect(() => {
    if (!contextMenu) return
    const close = () => setContextMenu(null)
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', close)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', close)
    }
  }, [contextMenu])
  async function updateHidden(action: string, session: Session) {
    setContextMenu(null)
    try {
      const list = await invoke('hidden-sessions', action, session.key)
      if (Array.isArray(list)) setHiddenKeys(new Set(list))
      if (action === 'hide' && selectedKey === session.key) setSelectedKey('')
      const autoHidden =
        (autoHide?.subSessions && (session.parentId || session.attachedToThreadId)) ||
        (autoHide?.empty && session.empty === true)
      setNotice(
        action === 'hide'
          ? '已隐藏会话，可在「已隐藏」列表中恢复。'
          : autoHidden
            ? '已取消手动隐藏，自动隐藏规则仍生效。'
            : '已重新显示该会话。',
      )
    } catch (e) {
      setError(ipcMessage(e))
    }
  }
  function openSessionMenu(session: Session, x: number, y: number) {
    setContextMenu({ session, x, y })
  }
  const [catalog, setCatalog] = useState<Catalog>({ providers: [], projects: [] })
  const [latestCodex, setLatestCodex] = useState<SessionPage | null>(null)
  const [searched, setSearched] = useState<{
    query: string
    provider: string
    revision: number
    results: Page[]
  } | null>(null)
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(true)
  const [moreBusy, setMoreBusy] = useState(false)
  const [requestedRows, setRequestedRows] = useState<ReadonlySet<string>>()
  const [error, setError] = useState('')
  const [provider, setProvider] = useState('')
  const [opened, setOpened] = useState<Record<string, boolean>>({})
  const [search, setSearch] = useState('')
  const [scope, setScope] = useState('')
  const [scoped, setScoped] = useState(false)
  const [view, setView] = useState<View>('projects')
  const [now, setNow] = useState(Date.now)
  const [recentError, setRecentError] = useState(false)
  const [autoSort, setAutoSort] = useState<boolean | null>(null)
  const [notePin, setNotePin] = useState<Pin | null>(null)
  const [showContentByDefault, setShowContentByDefault] = useState<boolean | null>(null)
  const [openRevision, setOpenRevision] = useState(0)
  const [settingBusy, setSettingBusy] = useState(false)
  const [settingError, setSettingError] = useState('')
  const noteSettings = useRef<HTMLDetailsElement>(null)
  const notePinRevision = useRef(0)
  const scroll = useRef<HTMLDivElement>(null)
  const positions = useRef<Partial<Record<View, { key: string; top: number }>>>({})
  const receivedProject = useRef(false)
  const viewRevision = useRef(0)
  useEffect(() => {
    let active = true,
      changed = false
    const off = window.desk.on('note-auto-sort', (value) => {
      changed = true
      setAutoSort(value === true)
    })
    invoke('note-auto-sort')
      .then((value) => {
        if (active && !changed) setAutoSort(value === true)
      })
      .catch((e) => {
        if (active) {
          setAutoSort(false)
          setSettingError(ipcMessage(e))
        }
      })
    return () => {
      active = false
      off?.()
    }
  }, [])
  useEffect(() => {
    let active = true,
      changed = false
    const off = window.desk.on('session-content-default', (value) => {
      changed = true
      setShowContentByDefault(value !== false)
    })
    invoke('session-content-default')
      .then((value) => {
        if (active && !changed) setShowContentByDefault(value !== false)
      })
      .catch((e) => {
        if (active && !changed) {
          setShowContentByDefault(true)
          setSettingError(ipcMessage(e))
        }
      })
    return () => {
      active = false
      off?.()
    }
  }, [])
  useEffect(() => {
    let active = true,
      changed = false
    const off = window.desk.on('note-pin', (value) => {
      changed = true
      notePinRevision.current++
      setNotePin(notePinValue(value))
    })
    invoke('note-pin')
      .then((value) => {
        if (active && !changed) setNotePin(notePinValue(value))
      })
      .catch((e) => {
        if (active && !changed) {
          setNotePin(notePinValue(null))
          setSettingError(ipcMessage(e))
        }
      })
    return () => {
      active = false
      off?.()
    }
  }, [])
  useEffect(() => {
    const close = (e: Event) => {
      const el = noteSettings.current
      if (el?.open && e.target instanceof Node && !el.contains(e.target)) el.open = false
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [])
  async function changeAutoSort(value: boolean) {
    setSettingBusy(true)
    setSettingError('')
    try {
      setAutoSort(await invoke('note-auto-sort', value))
    } catch (e) {
      setSettingError(ipcMessage(e))
    } finally {
      setSettingBusy(false)
    }
  }
  async function changeContentDefault(value: boolean) {
    setSettingBusy(true)
    setSettingError('')
    try {
      setShowContentByDefault((await invoke('session-content-default', value)) !== false)
    } catch (e) {
      setSettingError(ipcMessage(e))
    } finally {
      setSettingBusy(false)
    }
  }
  async function changeNotePin(key: keyof Pin, value: boolean) {
    setSettingBusy(true)
    setSettingError('')
    const revision = notePinRevision.current
    try {
      const result = await invoke('note-pin', { [key]: value })
      if (notePinRevision.current === revision) setNotePin(notePinValue(result))
    } catch (e) {
      setSettingError(ipcMessage(e))
    } finally {
      setSettingBusy(false)
    }
  }
  function changeView(next: View) {
    setOverview(false)
    setTodo(false)
    viewRevision.current++
    setView(next)
    invoke('list-view', next).catch((e) => setError(ipcMessage(e)))
  }
  useEffect(() => {
    const revision = viewRevision.current
    invoke('list-view')
      .then((value) => {
        if (viewRevision.current === revision && value === 'recent') setView(value)
      })
      .catch((e) => setError(ipcMessage(e)))
    const off = window.desk.on('list-view', (value) => {
      viewRevision.current++
      setView(value)
    })
    const fromTray = window.desk.on('session-view', (value) => {
      if (value === 'projects' || value === 'recent') changeView(value)
    })
    let timer: ReturnType<typeof setInterval> | undefined
    const stopClock = onPageVisibility((visible) => {
      clearInterval(timer)
      if (visible) {
        setNow(Date.now())
        timer = setInterval(() => setNow(Date.now()), 30000)
      }
    })
    return () => {
      clearInterval(timer)
      stopClock()
      off()
      fromTray()
    }
  }, [])
  useLayoutEffect(() => {
    const el = scroll.current
    if (!el) return
    const key = JSON.stringify([provider, scoped, scope, search, todo])
    const saved = positions.current[view]
    el.scrollTop = saved?.key === key ? saved.top : 0
    el.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' })
    return () => {
      positions.current[view] = { key, top: el.scrollTop }
    }
  }, [view, provider, scoped, scope, search, todo])

  const lastListed = useRef(0)
  const catalogRef = useRef(catalog)
  catalogRef.current = catalog
  const pendingJump = useRef<{ agent: string; id: string } | null>(null)
  const navigation = useRef(0)
  useEffect(() => {
    const onProject = ({
      project,
      agent,
      id,
      initial,
      fromTray,
      fromPet,
      focusNote: requested,
    }: import('./types').ProjectRequest) => {
      setOverview(false)
      setTodo(false)
      setFallback(null)
      focusNote(requested ? { key: agent + ':' + id } : null)
      const request = ++navigation.current
      pendingJump.current = null
      invalidatePageRequest()
      setError('')
      setArchived(false)
      setNotice('')
      if (!fromTray) setScope(project || '')
      setScoped(!!project && !id && !agent && !(initial ?? !receivedProject.current))
      receivedProject.current = true
      setSearch('')
      setProvider(agent || '')
      if (id && agent) setOpenRevision((value) => value + 1)
      if (fromPet && id && agent) {
        // Re-open even the currently selected session at its newest turn.
        setSelectedKey(agent + ':' + id)
        pendingJump.current = { agent, id }
        setOpened({})
        return refresh()
      }
      if (
        !fromPet &&
        fromTray &&
        catalogRef.current.providers.find((p) => p.id === agent)?.sessions.some((s) => s.id === id)
      ) {
        setSelectedKey(agent + ':' + id)
        return
      }
      setSelectedKey('')
      if (id && agent)
        invoke('locate', agent, id)
          .then((session) => {
            if (request !== navigation.current) return
            if (!session || session.id !== id) throw Error('找不到对应的本地会话')
            setCatalog((prev) => ({
              ...prev,
              providers: prev.providers.map((p) =>
                p.id === agent ? { ...p, sessions: mergeSessions(p.sessions, [session]) } : p,
              ),
            }))
            setSelectedKey(agent + ':' + id)
          })
          .catch((e) => {
            if (request === navigation.current) setError(ipcMessage(e))
          })
    }
    const offProject = window.desk?.on('project', onProject)
    const offExternal = window.desk?.on('external-session', onProject)
    return () => {
      navigation.current++
      offProject?.()
      offExternal?.()
    }
  }, [])
  const [selectedKey, setSelectedKey] = useState('')
  const [finalOnly, setFinalOnly] = useState(true)
  useEffect(() => {
    invoke('mode')
      .then(setFinalOnly)
      .catch((e) => setError(ipcMessage(e)))
    return window.desk.on('mode', setFinalOnly)
  }, [])
  const moreRequest = useRef(0)
  const query = search.trim().toLocaleLowerCase()
  const notes = useNotebooks(query)
  const matchingNotes = notes.rows
    .map((row) => {
      const matches = (row.sessions || [row]).filter(
        (s) =>
          (!provider || provider === s.provider) && (!scoped || workspaceKey(scope) === workspaceKey(s.workspace)),
      )
      const member =
        matches.find(
          (s) =>
            query &&
            [s.title, s.workspace].some((v) =>
              String(v || '')
                .toLocaleLowerCase()
                .includes(query),
            ),
        ) || matches[0]
      return member ? { ...row, ...member } : null
    })
    .filter((value) => value !== null)
  function openNote(row: NoteMember, pos?: number) {
    setOverview(false)
    const request = ++navigation.current
    const key = row.provider + ':' + row.id
    setSourceRequest(null)
    pendingJump.current = null
    setFallback({
      archived: false,
      updatedAt: 0,
      ...row,
      key,
      providerName: row.provider,
      summaryOnly: true,
      orphan: true,
      canResume: false,
    })
    if (!sessions.some((s) => s.key === key)) {
      invoke('locate', row.provider, row.id)
        .then((found) => {
          if (request === navigation.current && found?.id === row.id)
            setFallback((prev) =>
              prev?.key === key ? { ...found, key, provider: row.provider, providerName: row.provider } : prev,
            )
        })
        .catch(() => {}) // The note remains available even after the source was deleted.
    }
    setOpenRevision((value) => value + 1)
    setSelectedKey(key)
    focusNote({ key, pos })
  }
  function openSource(origin: Identity, href: string) {
    const row = candidateSessions.find((s) => s.provider === origin.provider && s.id === origin.id) || {
      ...origin,
      title: '来源会话',
      workspace: '',
    }
    openNote(row)
    setSourceRequest({ key: origin.provider + ':' + origin.id, href })
  }
  const codexReady = catalog.providers.some((entry) => entry.id === 'codex' && entry.status === 'ready')
  const matchingProviders = catalog.providers.filter((entry) => !provider || entry.id === provider)
  const currentSearch =
    searched?.query === query && searched.provider === provider && searched.revision === revision ? searched : null

  useEffect(() => {
    let active = true
    api
      .list(archived)
      .then(async (result) => {
        if (!active) return
        lastListed.current = Date.now()
        setCatalog(result)
        setLatestCodex(null)
        const target = pendingJump.current
        if (!target || archived) return
        const { agent, id } = target
        const page = result.providers.find((p) => p.id === agent)
        if (!page?.sessions.some((s) => s.id === id)) {
          try {
            const session = await invoke('locate', agent, id)
            if (!active || target !== pendingJump.current) return
            if (!session || session.id !== id || !page) throw Error('找不到对应的本地会话')
            setCatalog((prev) => ({
              ...prev,
              providers: prev.providers.map((p) =>
                p.id === agent ? { ...p, sessions: mergeSessions(p.sessions, [session]) } : p,
              ),
            }))
          } catch (e) {
            if (active && target === pendingJump.current) setError(ipcMessage(e))
          }
        }
        if (target === pendingJump.current) pendingJump.current = null
      })
      .catch((failure) => {
        if (active) setError(ipcMessage(failure))
      })
      .finally(() => {
        if (active) setBusy(false)
      })
    return () => {
      active = false
    }
  }, [revision, archived])

  useEffect(() => {
    if (archived || !codexReady || busy || query || (provider && provider !== 'codex')) return
    return watchRead({
      key: ['harness-sessions', 'recent', provider, revision],
      read: api.recent,
      interval: 12000,
      initial: false,
      result: (result) => {
        setRecentError(false)
        if (result)
          setLatestCodex((previous) => (JSON.stringify(previous) === JSON.stringify(result) ? previous : result))
      },
      error: () => setRecentError(true),
    }).stop
  }, [archived, codexReady, busy, provider, query, revision])

  useEffect(() => {
    if (!query || busy) return
    let active = true
    const ready = catalog.providers.filter(
      (entry) => entry.status === 'ready' && entry.cursor != null && (!provider || entry.id === provider),
    )
    const timer = setTimeout(async () => {
      const results = await fetchPages(ready, query, true)
      if (active) setSearched({ query, provider, revision, results })
    }, 300)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [query, provider, revision, busy, catalog.providers])

  const projects = useMemo(() => {
    const sources = catalog.providers.filter((p) => !provider || p.id === provider)
    // Older shared workers return only a flat list.
    if (!sources.some((p) => Array.isArray(p.projects))) return latestCodex?.projects || catalog.projects || []
    return sources.flatMap((p) => (p.id === 'codex' && latestCodex?.projects) || p.projects || [])
  }, [catalog, provider, latestCodex])
  const sessions = useMemo<Session[]>(() => {
    const root = workspaceKey(scope)
    const inScope = (value?: string) => {
      if (!value) return false
      const dir = workspaceKey(value)
      return dir === root || dir.startsWith(root === '/' ? '/' : root + '/')
    }
    const scopedProjects = new Set(
      projects.filter((p) => p.roots.some((dir) => workspaceKey(dir) === root)).map((p) => p.id),
    )
    return catalog.providers
      .flatMap((entry) => {
        if (provider && entry.id !== provider) return []
        const found = currentSearch?.results.find((result) => result.id === entry.id)?.sessions || []
        const newest = entry.id === 'codex' ? latestCodex : null
        const base = newest?.indexed ? entry.sessions.filter((s) => s.archived) : entry.sessions
        return mergeSessions(mergeSessions(base, newest?.sessions || []), found).map((session) => ({
          ...session,
          provider: entry.id,
          providerName: entry.name,
          key: entry.id + ':' + session.id,
        }))
      })
      .filter(
        (s) =>
          !scoped ||
          scopedProjects.has(s.projectId || '') ||
          inScope(s.workspace) ||
          inScope((s as RecordSession & { mainRoot?: string }).mainRoot) ||
          s.roots?.some(inScope),
      )
      .map((s) => ({ ...s, hiddenReason: hiddenReason(s) }))
      .filter((s) => (hiddenView ? !!s.hiddenReason : !s.hiddenReason))
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }, [catalog, latestCodex, currentSearch, provider, scope, scoped, projects, hiddenView, hiddenKeys, autoHide])
  const candidateSessions = useMemo(
    () => [
      ...new Map(
        [
          ...catalog.providers.flatMap((entry) =>
            mergeSessions(entry.sessions, entry.id === 'codex' ? latestCodex?.sessions || [] : []).map(
              (session) => ({
                ...session,
                provider: entry.id,
                providerName: entry.name,
                key: entry.id + ':' + session.id,
              }),
            ),
          ),
          ...sessions,
        ].map((session) => [session.key, session]),
      ).values(),
    ],
    [catalog.providers, latestCodex, sessions],
  )
  async function searchSessions(term: string, cursors?: Cursors) {
    const providers = catalog.providers.filter((p) => p.status === 'ready' && (!cursors || cursors[p.id] != null))
    const results = await Promise.all(
      providers.map(async (p) => {
        try {
          return { provider: p, result: await api.more(p.id, cursors?.[p.id] ?? null, term) }
        } catch (error) {
          return { provider: p, error: ipcMessage(error) }
        }
      }),
    )
    const next: Cursors = { ...cursors },
      found: Session[] = [],
      errors: string[] = []
    for (const { provider: p, result, error } of results) {
      if (!result) {
        errors.push(p.name + '：' + error)
        next[p.id] = null
        continue
      }
      next[p.id] = result.cursor
      found.push(
        ...result.sessions.map((s) => ({ ...s, provider: p.id, providerName: p.name, key: p.id + ':' + s.id })),
      )
    }
    return { sessions: found, cursors: next, errors }
  }
  const { groups, shown, recent } = useMemo(() => {
    const parents = new Map(sessions.map((s) => [s.key, s]))
    const groupedSessions = sessions.map((session) => {
      const parent = session.parentId && parents.get(session.provider + ':' + session.parentId)
      return parent
        ? { ...session, projectId: parent.projectId, groupId: parent.groupId, pin: parent.pin }
        : session
    })
    const groups = projectGroups(projects, groupedSessions, view === 'projects').flatMap((group) => {
      if (!group.sessions.length && (archived || !provider || scoped || view !== 'projects')) return []
      if (!query) return [group]
      if ([group.name, ...group.roots].some((text) => text.toLocaleLowerCase().includes(query))) return [group]
      const matches = group.sessions.filter((session) =>
        [session.title, session.workspace, ...(session.roots || [])].some((text) =>
          text.toLocaleLowerCase().includes(query),
        ),
      )
      const ids = new Set(matches.map((session) => session.key))
      for (const session of matches) if (session.parentId) ids.add(session.provider + ':' + session.parentId)
      return matches.length
        ? [{ ...group, sessions: group.sessions.filter((session) => ids.has(session.key)) }]
        : []
    })
    const shown = groups.flatMap((group) => group.sessions)
    const recent = shown
      .filter((session) => !session.archived)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 3)
    return { groups, shown, recent }
  }, [sessions, projects, view, archived, provider, scoped, query])
  const { pinned, listGroups, timelineTree, timeline, groupNames } = useMemo(() => {
    const pinned = pinnedNoteSessions(shown, notes.allRows, notePin)
    const pinnedKeys = new Set(pinned.map((session) => session.key))
    const listGroups = groups
      .map((group) => ({ ...group, sessions: group.sessions.filter((session) => !pinnedKeys.has(session.key)) }))
      .filter((group, index) => group.sessions.length || !groups[index].sessions.length)
    const common = { pinned, listGroups }
    if (view !== 'recent')
      return { ...common, timelineTree: null, timeline: [], groupNames: new Map<string, string>() }
    const timelineTree = sideTree(listGroups.flatMap((group) => group.sessions))
    const groupNames = new Map(
      groups.flatMap((group) => group.sessions.map((session) => [session.key, group.name])),
    )
    const timeline = timelineTree.roots
      .map((session) => ({
        session,
        project: groupNames.get(session.key),
        stamp: (timelineTree.children.get(session.key) || []).reduce(
          (latest, child) => Math.max(latest, child.updatedAt || 0),
          session.updatedAt || 0,
        ),
      }))
      .sort((a, b) => b.stamp - a.stamp)
    return { ...common, timelineTree, timeline, groupNames }
  }, [groups, shown, view, notes.allRows, notePin])
  const selected = useMemo(
    () =>
      sessions.find((session) => session.key === selectedKey) || (fallback?.key === selectedKey ? fallback : null),
    [sessions, selectedKey, fallback],
  )
  useEffect(() => {
    const publish = () =>
      invoke(
        'pet-selection',
        !document.hidden && !overview && !todo && selected
          ? { provider: selected.provider, id: selected.id }
          : null,
      ).catch(() => {})
    publish()
    const off = window.desk.on('pet-context-request', publish)
    document.addEventListener('visibilitychange', publish)
    window.addEventListener('focus', publish)
    return () => {
      off?.()
      document.removeEventListener('visibilitychange', publish)
      window.removeEventListener('focus', publish)
    }
  }, [selected?.provider, selected?.id, overview, todo])
  const rootKey = timelineTree?.rootKeys.get(selected?.key || '')
  const paged = query ? currentSearch?.results || [] : matchingProviders
  const remaining = paged.filter(
    (entry) => entry.status === 'ready' && (entry.cursor != null || entry.retrySearch),
  )
  const searching = !!query && !currentSearch
  const pageError = paged.find((entry) => entry.pageError)?.pageError

  function invalidatePageRequest() {
    moreRequest.current++
    setMoreBusy(false)
  }

  function refresh() {
    invalidatePageRequest()
    setBusy(true)
    setError('')
    setLatestCodex(null)
    setRequestedRows(undefined)
    setSearched(null)
    setRevision((value) => value + 1)
  }

  useEffect(
    () =>
      window.desk.on('session-changed', ({ provider, id, action }) => {
        setSelectedKey((key) => (key === provider + ':' + id ? '' : key))
        setFallback((session) => (session?.key === provider + ':' + id ? null : session))
        setCatalog((previous) => ({
          ...previous,
          providers: previous.providers.map((entry) =>
            entry.id === provider ? { ...entry, sessions: entry.sessions.filter((row) => row.id !== id) } : entry,
          ),
        }))
        setNotice(
          {
            archive: '已归档，可在「已归档」中恢复。',
            unarchive: '已恢复到会话列表。',
            delete: '会话已永久删除。',
          }[action] || '',
        )
        refresh()
      }),
    [],
  )

  function toggleArchive() {
    setOverview(false)
    setTodo(false)
    setFallback(null)
    navigation.current++
    pendingJump.current = null
    setHiddenView(false)
    setArchived(!archived)
    if (provider === 'antigravity') setProvider('')
    setSearch('')
    setScoped(false)
    setSelectedKey('')
    setNotice('')
    setCatalog({ providers: [], projects: [] })
    refresh()
  }

  function toggleHiddenView() {
    setOverview(false)
    setTodo(false)
    setFallback(null)
    navigation.current++
    pendingJump.current = null
    if (archived) {
      setArchived(false)
      setCatalog({ providers: [], projects: [] })
      refresh()
    }
    setHiddenView(!hiddenView)
    setSearch('')
    setScoped(false)
    setSelectedKey('')
    setNotice('')
  }

  function chooseProvider(id: string) {
    setOverview(false)
    setFallback(null)
    navigation.current++
    pendingJump.current = null
    if (id === provider && !scoped && !search) return
    if (!busy && Date.now() - lastListed.current > 12000) refresh()
    else invalidatePageRequest()
    setSearch('')
    setScoped(false)
    setProvider(id)
  }

  async function loadMore() {
    const request = ++moreRequest.current
    setMoreBusy(true)
    const results = await fetchPages(remaining, query)
    if (request !== moreRequest.current) return
    setRequestedRows(new Set(results.flatMap((group) => group.sessions.map((row) => group.id + ':' + row.id))))
    // Search and browse keep independent cursors so clearing the search restores the loaded groups.
    const update = (entries: Page[]) =>
      entries.map((entry) => results.find((result) => result.id === entry.id) || entry)
    if (query) setSearched((previous) => previous && { ...previous, results: update(previous.results) })
    else setCatalog((previous) => ({ ...previous, providers: update(previous.providers) }))
    setMoreBusy(false)
  }

  function changeMode(value: boolean) {
    setFinalOnly(value)
    invoke('mode', value).catch((e) => {
      setFinalOnly(!value)
      setError(ipcMessage(e))
    })
  }

  function selectSession(key: string) {
    setOverview(false)
    setFallback(null)
    focusNote(null)
    setSourceRequest(null)
    navigation.current++
    pendingJump.current = null
    setOpenRevision((value) => value + 1)
    setSelectedKey(key)
    setNotice('')
    const group = groups.find((entry) => entry.sessions.some((session) => session.key === key))
    if (group) setOpened((previous) => ({ ...previous, [query ? `search:${group.id}` : group.id]: true }))
  }

  async function openOverviewSession(provider: OverviewProvidersItem, session: RecordSession) {
    const request = ++navigation.current,
      key = provider.id + ':' + session.id
    setOverview(false)
    setTodo(false)
    setSearch('')
    setScoped(false)
    setProvider('')
    setNotice('')
    setError('')
    setSourceRequest(null)
    focusNote(null)
    pendingJump.current = null
    if (archived) {
      setArchived(false)
      setCatalog({ providers: [], projects: [] })
      refresh()
    }
    try {
      // Locate before opening so the shared backend has registered this session.
      const found = await invoke('locate', provider.id, session.id)
      if (request !== navigation.current) return
      if (!found || found.id !== session.id) throw Error('找不到对应的本地会话')
      setCatalog((prev) => ({
        ...prev,
        providers: prev.providers.map((p) =>
          p.id === provider.id ? { ...p, sessions: mergeSessions(p.sessions, [found]) } : p,
        ),
      }))
      setFallback({ ...found, key, provider: provider.id, providerName: provider.name })
      setOpenRevision((value) => value + 1)
      setSelectedKey(key)
    } catch (e) {
      if (request === navigation.current) setError(ipcMessage(e))
    }
  }

  return (
    <Markers.Provider value={notes.markers}>
      <section className="harness-history" aria-label="本机会话">
        <section className="session-list" aria-label="会话列表">
          <div className="session-list-heading">
            <div className="harness-heading">
              <h1>
                <img alt="" src={brand} width="25" height="25" />
                {archived ? '已归档' : hiddenView ? '已隐藏' : '本机会话'}
              </h1>
              <Button
                variant="ghost"
                size="icon"
                className="harness-refresh"
                aria-label={hiddenView ? '返回本机会话' : '已隐藏'}
                title={hiddenView ? '返回本机会话' : `已隐藏${hiddenKeys.size ? ` (${hiddenKeys.size})` : ''}`}
                aria-pressed={hiddenView}
                onClick={toggleHiddenView}
                disabled={busy}
              >
                {hiddenView ? <Eye size={16} /> : <EyeOff size={16} />}
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="harness-refresh"
                aria-label={archived ? '返回本机会话' : '已归档'}
                title={archived ? '返回本机会话' : '已归档'}
                aria-pressed={archived}
                onClick={toggleArchive}
                disabled={busy}
              >
                {archived ? <ArchiveRestore size={16} /> : <Archive size={16} />}
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="harness-refresh"
                aria-label="刷新会话"
                title="刷新会话"
                onClick={refresh}
                disabled={busy}
              >
                <RefreshCw size={16} className={busy ? 'spin' : ''} />
              </Button>
              <details
                className="session-settings"
                ref={noteSettings}
                onBlur={(e) => {
                  if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && noteSettings.current) {
                    noteSettings.current.open = false
                    noteSettings.current.querySelector('summary')?.focus()
                  }
                }}
              >
                <summary className="harness-refresh" aria-label="会话设置" title="会话设置">
                  <Settings2 size={16} />
                </summary>
                <div className="session-settings-panel" role="group" aria-label="会话设置">
                  <strong>会话设置</strong>
                  <label>
                    <span>
                      默认显示会话内容<small>关闭后，打开会话时先显示笔记与详情，可随时展开会话内容。</small>
                    </span>
                    <Switch
                      aria-label="默认显示会话内容"
                      checked={showContentByDefault === true}
                      disabled={showContentByDefault === null || settingBusy}
                      onCheckedChange={(checked) => changeContentDefault(checked)}
                    />
                  </label>
                  <label>
                    <span>
                      待办自动排序<small>状态变更后，未完成的任务排在已完成和已取消的任务前面。保留任务层级和组内顺序。</small>
                    </span>
                    <Switch
                      aria-label="待办自动排序"
                      checked={autoSort === true}
                      disabled={autoSort === null || settingBusy}
                      onCheckedChange={(checked) => changeAutoSort(checked)}
                    />
                  </label>
                  <label>
                    <span>置顶有笔记的会话</span>
                    <Switch
                      aria-label="置顶有笔记的会话"
                      checked={notePin?.enabled === true}
                      disabled={notePin === null || settingBusy}
                      onCheckedChange={(checked) => changeNotePin('enabled', checked)}
                    />
                  </label>
                  {notePin?.enabled && (
                    <div className="note-pin-options">
                      <label>
                        <span>仅置顶含未完成待办的会话</span>
                        <Switch
                          aria-label="仅置顶含未完成待办的会话"
                          checked={notePin.pendingOnly}
                          disabled={settingBusy}
                          onCheckedChange={(checked) => changeNotePin('pendingOnly', checked)}
                        />
                      </label>
                      <label>
                        <span>
                          共享笔记只置顶一个会话<small>按会话最近更新时间选择。</small>
                        </span>
                        <Switch
                          aria-label="共享笔记只置顶一个会话"
                          checked={notePin.onePerNote}
                          disabled={settingBusy}
                          onCheckedChange={(checked) => changeNotePin('onePerNote', checked)}
                        />
                      </label>
                    </div>
                  )}
                  {autoHide && (
                    <>
                      <label>
                        <span>自动隐藏子会话和侧边聊天</span>
                        <Switch
                          checked={autoHide.subSessions}
                          disabled={settingBusy}
                          onCheckedChange={(checked) => changeAutoHide('subSessions', checked)}
                        />
                      </label>
                      <label>
                        <span>自动隐藏空会话</span>
                        <Switch
                          checked={autoHide.empty}
                          disabled={settingBusy}
                          onCheckedChange={(checked) => changeAutoHide('empty', checked)}
                        />
                      </label>
                    </>
                  )}
                  {logLevel && (
                    <>
                      <label>
                        <span>日志级别</span>
                        <select
                          value={logLevel}
                          disabled={settingBusy}
                          onChange={(e) => changeLogLevel(e.target.value)}
                        >
                          <option value="info">信息</option>
                          <option value="warn">警告</option>
                          <option value="error">错误</option>
                        </select>
                      </label>
                      <Button
                        variant="outline"
                        size="sm"
                        className="copy-session-diagnostics"
                        type="button"
                        disabled={settingBusy}
                        onClick={copyDiagnostics}
                      >
                        复制诊断信息
                      </Button>
                    </>
                  )}
                  {diagnosticsStatus && <div role="status">{diagnosticsStatus}</div>}
                  {settingError && <p role="alert">{settingError}</p>}
                </div>
              </details>
            </div>
            <label className="session-search">
              <Search size={15} />
              <Input
                type="search"
                aria-label="搜索项目和会话"
                placeholder="搜索项目、会话或笔记"
                maxLength={300}
                value={search}
                onChange={(event) => {
                  invalidatePageRequest()
                  setSearch(event.target.value)
                }}
              />
            </label>
            {scope && (
              <div className="session-scope" role="group" aria-label="项目范围">
                <button aria-pressed={!scoped} onClick={() => setScoped(false)}>
                  全部项目
                </button>
                <button title={scope} aria-pressed={scoped} onClick={() => setScoped(true)}>
                  <Folder size={13} />
                  {shortWorkspace(scope)}
                </button>
              </div>
            )}
            {catalog.providers.length > 0 && (
              <div className="harness-providers" role="group" aria-label="按 Harness 筛选">
                <button className="harness-provider" aria-pressed={!provider} onClick={() => chooseProvider('')}>
                  全部
                </button>
                {catalog.providers.map((entry) => (
                  <button
                    key={entry.id}
                    className="harness-provider"
                    aria-label={entry.name}
                    aria-pressed={provider === entry.id}
                    onClick={() => chooseProvider(entry.id)}
                    title={[entry.name, entry.version, entry.message].filter((value) => !!value).join(' · ')}
                  >
                    <AgentLogo id={entry.id} unavailable={entry.status !== 'ready'} />
                    <span>{entry.name}</span>
                    <span className="compact-name">{entry.id === 'claude' ? 'Claude' : entry.name}</span>
                  </button>
                ))}
              </div>
            )}
            <div className="view-strip">
              <div className="session-views" role="group" aria-label="会话视图">
                <button
                  aria-label="按项目"
                  title="按项目"
                  aria-pressed={!overview && !todo && view === 'projects'}
                  onClick={() => changeView('projects')}
                >
                  <Folders size={14} />
                  <span>按项目</span>
                </button>
                <button
                  aria-label="最近更新"
                  title="最近更新"
                  aria-pressed={!overview && !todo && view === 'recent'}
                  onClick={() => changeView('recent')}
                >
                  <Clock3 size={14} />
                  <span>最近更新</span>
                </button>
                <button
                  aria-label="统计视图"
                  title="统计视图"
                  aria-pressed={overview}
                  onClick={() => {
                    setTodo(false)
                    setOverview(true)
                  }}
                >
                  <BarChart3 size={14} />
                  <span>统计</span>
                </button>
              </div>
              <button
                className="todo-toggle"
                aria-label="跨会话待办"
                title="跨会话待办"
                aria-pressed={todo}
                onClick={() => {
                  setOverview(false)
                  setAllNotes(false)
                  setTodo(!todo)
                }}
              >
                <ListChecks size={16} />
                {matchingNotes.reduce((n, x) => n + x.items.filter(isPending).length, 0)}
              </button>
            </div>
          </div>
          <TimeContext.Provider value={now}>
            <div ref={scroll} className="session-list-scroll" aria-busy={busy || searching || moreBusy}>
              {recentError && !archived && !query && (
                <p className="session-empty" role="status">
                  自动刷新失败，保留上次结果。
                  <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    onClick={() => {
                      setRecentError(false)
                      refresh()
                    }}
                  >
                    重试
                  </Button>
                </p>
              )}
              {notice && (
                <p className="session-empty" role="status">
                  {notice}
                </p>
              )}
              {error && (
                <p className="session-empty error" role="alert">
                  {error}
                </p>
              )}
              {notes.error && <p role="alert">{notes.error}</p>}
              {todo && (
                <div className="session-views note-views">
                  <button aria-pressed={!allNotes} onClick={() => setAllNotes(false)}>
                    未完成
                  </button>
                  <button aria-pressed={allNotes} onClick={() => setAllNotes(true)}>
                    全部笔记
                  </button>
                </div>
              )}
              {todo && allNotes && !matchingNotes.length && <p className="session-empty">没有找到笔记。</p>}
              {(todo || query) && (
                <NoteResults
                  rows={matchingNotes}
                  todo={todo && !allNotes}
                  open={openNote}
                  toggle={notes.toggle}
                  logo={(id) => <AgentLogo id={id} />}
                />
              )}
              {!todo && (
                <>
                  {matchingProviders
                    .filter((entry) => entry.message && (provider || entry.status === 'error'))
                    .map((entry) => (
                      <p className="session-empty error" key={entry.id} role="status">
                        {entry.name} · {entry.message}
                      </p>
                    ))}
                  {pinned.length > 0 && (
                    <section className="session-pinned" aria-label="笔记置顶的会话">
                      <h2 className="session-list-label">笔记置顶</h2>
                      {pinned.map((session) => (
                        <SessionRow
                          key={session.key}
                          session={session}
                          selected={selected}
                          selectSession={selectSession}
                          onContextMenu={openSessionMenu}
                          project={view === 'recent' ? groupNames.get(session.key) : undefined}
                        />
                      ))}
                    </section>
                  )}
                  {view === 'recent' && timeline.length > 0 && (
                    <section className="session-recent" aria-label="最近更新的会话">
                      <ReadingList
                        key={JSON.stringify([provider, query, archived, hiddenView, scoped, scope])}
                        rows={timeline}
                        reveal={requestedRows}
                        selected={rootKey}
                        rowKey={(row) => row.session.key}
                        scrollParent=".session-list-scroll"
                        estimate={64}
                      >
                        {({ session, project }) => (
                          <SessionTree
                            key={session.key}
                            session={session}
                            project={project}
                            childrenById={timelineTree!.children}
                            selected={selected}
                            selectSession={selectSession}
                            onContextMenu={openSessionMenu}
                          />
                        )}
                      </ReadingList>
                    </section>
                  )}
                  {searching && (
                    <p className="session-empty" role="status">
                      正在搜索会话…
                    </p>
                  )}
                  {!groups.length && !(query && matchingNotes.length) && !searching && (
                    <p className="session-empty" role="status">
                      {busy
                        ? '正在检测 Harness 并读取项目…'
                        : query
                          ? remaining.length
                            ? '当前范围暂无匹配。'
                            : '没有匹配的项目或会话。'
                          : '暂无会话。'}
                    </p>
                  )}
                  {view === 'projects' && listGroups.length > 0 && (
                    <ProjectList
                      key={JSON.stringify([provider, query, archived, hiddenView, scoped, scope])}
                      groups={listGroups}
                      opened={opened}
                      setOpened={setOpened}
                      selected={selected}
                      searching={!!query}
                      reveal={requestedRows}
                      selectSession={selectSession}
                      onContextMenu={openSessionMenu}
                    />
                  )}
                  {pageError && (
                    <p className="session-empty error" role="alert">
                      {pageError}
                    </p>
                  )}
                  {remaining.length > 0 && !searching && (
                    <div className="session-load-more">
                      <Button
                        variant="outline"
                        size="sm"
                        className="secondary"
                        disabled={busy || moreBusy}
                        onClick={loadMore}
                      >
                        {moreBusy ? '正在读取…' : pageError ? '重试' : query ? '搜索更早的会话' : '加载更早会话'}
                      </Button>
                    </div>
                  )}
                </>
              )}
            </div>
          </TimeContext.Provider>
          {catalog.providers.length > 0 && (
            <div
              className="session-list-footer"
              title={matchingProviders
                .map((entry) => [entry.name, entry.version, entry.message].filter((value) => !!value).join(' '))
                .join('\n')}
            >
              {['claude', 'codex', 'antigravity'].includes(provider) && !archived && (
                <AgentHooks key={provider} agent={provider} />
              )}
              <span>
                {query ? '匹配' : '当前范围'} {shown.length} 条
              </span>
              <span>
                {matchingProviders
                  .filter((entry) => entry.version)
                  .map((entry) => `${entry.id === 'claude' ? 'Claude' : entry.name} ${entry.version}`)
                  .join(' · ')}
              </span>
            </div>
          )}
        </section>
        {overview ? (
          <SessionOverview notes={notes} logo={(id) => <AgentLogo id={id} />} onOpen={openOverviewSession} />
        ) : selected ? (
          showContentByDefault === null ? (
            <div className="session-placeholder" role="status">
              正在读取会话设置…
            </div>
          ) : (
            <SessionReader
              key={selected.key}
              revision={revision}
              focus={focus}
              session={selected}
              finalOnly={finalOnly}
              autoSort={autoSort === true}
              showContentByDefault={showContentByDefault}
              openRevision={openRevision}
              onModeChange={changeMode}
              candidates={candidateSessions}
              searchSessions={searchSessions}
              openSession={openNote}
              openSource={openSource}
              sourceRequest={sourceRequest}
              clearSourceRequest={(request) =>
                setSourceRequest((current) => (current === request ? null : current))
              }
            />
          )
        ) : (
          <div className="session-placeholder">
            <img src={brand} width="46" height="46" alt="" />
            <h2>{archived ? '已归档' : '阅读本地会话'}</h2>
            <p>
              {archived
                ? '选择归档会话以查看内容、恢复或永久删除。'
                : recent.length
                  ? '从最近的会话继续阅读，或在左侧搜索项目。'
                  : '从左侧选择一个本地会话。'}
            </p>
            {recent.slice(0, 3).map((session) => (
              <button key={session.key} onClick={() => selectSession(session.key)}>
                <AgentLogo id={session.provider} name={session.providerName} />
                <span>{session.title}</span>
              </button>
            ))}
          </div>
        )}
        {contextMenu && (
          <div
            className="session-context-menu"
            role="menu"
            style={{
              left: Math.min(contextMenu.x, window.innerWidth - 150),
              top: Math.min(contextMenu.y, window.innerHeight - 60),
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {hiddenKeys.has(contextMenu.session.key) ? (
              <button role="menuitem" onClick={() => updateHidden('unhide', contextMenu.session)}>
                <Eye size={14} />
                重新显示
              </button>
            ) : (
              <button role="menuitem" onClick={() => updateHidden('hide', contextMenu.session)}>
                <EyeOff size={14} />
                隐藏会话
              </button>
            )}
          </div>
        )}
      </section>
    </Markers.Provider>
  )
}
