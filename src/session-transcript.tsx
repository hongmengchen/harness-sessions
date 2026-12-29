import { Button } from './hd/controls'
import type { Message } from '../v2/api/client'
import type { Components } from 'react-markdown'

type Block = NonNullable<Message['blocks']>[number]
type Group = { role: string; sourceId?: string; blocks: Block[] }
type Snapshot = { messages: Message[]; next: number | null; top: number }
type Source = { href: string }
type Props = {
  provider: string
  id: string
  finalOnly: boolean
  excerpt: (text: string) => void
  source: Source | null
  clearSource: () => void
}

import React, { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { BookmarkPlus, ListPlus, Activity, ChevronUp, ChevronRight, FileCode2 } from 'lucide-react'

import { api, ipcMessage } from './api.ts'
const markdownPlugins = [remarkGfm]

function MessageLink({ href = '', children }: React.ComponentProps<'a'>) {
  const [failed, setFailed] = useState(false)
  const fragment = href?.startsWith('#')
  if (!fragment && !/^https?:\/\//i.test(href || '')) return <span>{children}</span>

  function follow(event: React.MouseEvent) {
    event.preventDefault()
    if (fragment) {
      document.getElementById(href.slice(1))?.scrollIntoView({ block: 'nearest' })
    } else {
      api.openLink(href).then(
        () => setFailed(false),
        () => setFailed(true),
      )
    }
  }

  return (
    <>
      <a href={href} onClick={follow}>
        {children}
      </a>
      {failed && (
        <span className="message-link-error" role="status">
          链接无法打开
        </span>
      )}
    </>
  )
}

const markdownComponents: Components = {
  a: MessageLink,
  img: ({ alt }) => <span className="message-attachment">图片附件{alt ? ` · ${alt}` : ''}</span>,
  table: ({ children }) => (
    <div className="message-table">
      <table>{children}</table>
    </div>
  ),
}

function MessageMarkdown({ text }: { text: string }) {
  return (
    <div className="session-markdown">
      <Markdown skipHtml remarkPlugins={markdownPlugins} components={markdownComponents}>
        {text}
      </Markdown>
    </div>
  )
}

function ActivityBlock({ block }: { block: Block }) {
  const [expanded, setExpanded] = useState(false)
  if (!block.label) return <MessageMarkdown text={block.text} />
  if (!block.text) return <div className="activity-label">{block.label}</div>
  return (
    <details className="activity-block" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary title={block.label}>
        {block.kind === 'diff' ? <FileCode2 size={14} /> : <ChevronRight size={14} />}
        <span>{block.label}</span>
      </summary>
      {expanded && <pre>{block.text}</pre>}
    </details>
  )
}

function MessageActivity({ blocks }: { blocks: Block[] }) {
  const [visited, setVisited] = useState(false)
  return (
    <details
      className="message-activity"
      onToggle={(event) => {
        if (event.currentTarget.open) setVisited(true)
      }}
    >
      <summary>
        <Activity size={15} />
        <span>过程记录</span>
        <span className="activity-count">{blocks.length} 项</span>
        <ChevronRight size={15} className="activity-arrow" />
      </summary>
      {visited && (
        <div className="message-activity-body">
          {blocks.map((block, index) => (
            <ActivityBlock key={index} block={block} />
          ))}
        </div>
      )}
    </details>
  )
}

function transcriptGroups(messages: Message[]) {
  const groups: Group[] = []
  for (const message of messages) {
    const blocks = (
      message.blocks || (message.text ? [{ text: message.text, kind: 'text', label: '' }] : [])
    ).filter((block) => block.text || block.label)
    if (!blocks.length) continue
    const previous = groups.at(-1)
    if (message.role === 'activity' && previous?.role === 'activity') previous.blocks.push(...blocks)
    else groups.push({ role: message.role, blocks, sourceId: message.sourceId })
  }
  return groups
}

async function fingerprint(message: Group) {
  const data = new TextEncoder().encode(
    JSON.stringify([message.role, message.sourceId, message.blocks.map((b) => b.text)]),
  )
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

export default memo(function Transcript({ provider, id, finalOnly, excerpt, source, clearSource }: Props) {
  const [notice, report] = useState('')
  const [back, returnTo] = useState<Snapshot | null>(null)
  const [target, go] = useState<{ top?: number; index?: number } | null>(null)
  const saved = useRef<{ item?: HTMLElement; offset: number; bottom: boolean } | null>(null)
  const locating = useRef<Source | null>(null)
  async function extract(event: React.MouseEvent<HTMLButtonElement>, message: Group, task: boolean) {
    const el = event.currentTarget.closest('article')
    if (!el) return
    const selection = window.getSelection()
    const selected =
      selection && selection.rangeCount && el.contains(selection.anchorNode) && el.contains(selection.focusNode)
    const raw =
      (selected && selection.toString().trim()) ||
      message.blocks
        .map((b) => b.text)
        .join('\n\n')
        .trim()
    const hash = await fingerprint(message)
    if (!el.isConnected) return
    const origin = encodeURIComponent(id).replace(
      /[!'()*]/g,
      (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase(),
    )
    const ref = '[回到原文](#source-' + (finalOnly ? 'f' : 'a') + '-' + hash + '-' + provider + '-' + origin + ')'
    const prefix = task
      ? '- [ ] ' + raw.replace(/\s+/g, ' ') + ' '
      : raw
          .split('\n')
          .map((line) => '> ' + line)
          .join('\n') + '\n\n'
    excerpt(prefix + ref)
  }
  useLayoutEffect(() => {
    const el = viewport.current!
    function remember() {
      const top = el.getBoundingClientRect().top
      const item = [...el.querySelectorAll('article')].find((a) => a.getBoundingClientRect().bottom > top)
      saved.current = {
        item,
        offset: item ? item.getBoundingClientRect().top - top : 0,
        bottom: el.scrollHeight - el.clientHeight - el.scrollTop < 3,
      }
    }
    let width = el.clientWidth
    const observer = new ResizeObserver(() => {
      if (!el.getClientRects().length) return
      if (width === el.clientWidth) return
      width = el.clientWidth
      const s = saved.current
      if (s?.bottom) el.scrollTop = el.scrollHeight
      else if (s?.item?.isConnected)
        el.scrollTop += s.item.getBoundingClientRect().top - el.getBoundingClientRect().top - s.offset
      remember()
    })
    observer.observe(el)
    el.addEventListener('scroll', remember, { passive: true })
    return () => {
      observer.disconnect()
      el.removeEventListener('scroll', remember)
    }
  }, [])

  const viewport = useRef<HTMLDivElement>(null)
  const anchor = useRef<number | 'bottom' | null>(null)
  const [request, setRequest] = useState<{ cursor: number | null }>({ cursor: null })
  const [next, setNext] = useState<number | null>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    api
      .read(provider, id, request.cursor, finalOnly)
      .then((page) => {
        if (!active) return
        const el = viewport.current!
        anchor.current = request.cursor === null ? 'bottom' : el.scrollHeight - el.scrollTop
        setMessages((previous) => (request.cursor === null ? page.messages : [...page.messages, ...previous]))
        setNext(page.cursor === request.cursor ? null : page.cursor)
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
  }, [provider, id, request, finalOnly])

  useLayoutEffect(() => {
    if (busy || anchor.current === null) return
    const el = viewport.current!
    el.scrollTop = anchor.current === 'bottom' ? el.scrollHeight : el.scrollHeight - anchor.current
    anchor.current = null
  }, [messages, busy])

  function load(cursor: number | null) {
    setBusy(true)
    setError('')
    setRequest({ cursor })
  }

  useEffect(() => {
    if (
      !source ||
      busy ||
      error ||
      source === locating.current ||
      source.href.startsWith('#source-f-') !== finalOnly
    )
      return
    locating.current = source
    let cancelled = false
    const el = viewport.current!
    const snapshot = { messages, next, top: el.scrollTop }
    const href = source.href
    async function seek() {
      let page = back ? { messages: back.messages, cursor: back.next } : { messages, cursor: next }
      const seen = new Set<number>()
      let found: { index: number; messages: Message[]; cursor: number | null } | null = null
      report('正在定位原文…')
      while (!cancelled) {
        const groups = transcriptGroups(page.messages)
        for (const [i, m] of groups.entries()) {
          if (m.role === 'activity' || !href.endsWith(await fingerprint(m))) continue
          if (found) throw Error('多条消息内容相同，请根据摘录核对原文。')
          found = { ...page, index: i }
        }
        if (page.cursor == null || (found && groups[found.index]?.sourceId)) break
        if (seen.has(page.cursor)) throw Error('历史分页已变化，请刷新后重试。')
        seen.add(page.cursor)
        if (cancelled) return
        page = await api.read(provider, id, page.cursor, finalOnly)
      }
      if (cancelled) return
      if (!found) throw Error('未找到原文，摘录仍保留在笔记中。')
      returnTo(back || snapshot)
      setMessages(found.messages)
      setNext(found.cursor)
      go({ index: found.index })
      report('')
    }
    seek()
      .catch((e) => {
        if (!cancelled) report(ipcMessage(e))
      })
      .finally(() => {
        if (!cancelled) clearSource()
      })
    return () => {
      cancelled = true
    }
  }, [source, busy, error, finalOnly])
  useLayoutEffect(() => {
    if (!target) return
    const el = viewport.current!
    if (target.top != null) {
      el.scrollTop = target.top
      return
    }
    const item = el.querySelector('[data-index="' + target.index + '"]')
    item?.scrollIntoView({ block: 'center' })
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
      item?.animate([{ background: 'var(--tint)' }, { background: 'transparent' }], { duration: 1800 })
  }, [target])
  const groups = transcriptGroups(messages)
  return (
    <div ref={viewport} className="session-reader-scroll" tabIndex={0} aria-label="会话消息" aria-busy={busy}>
      {(notice || back) && (
        <div className="source-status" role="status">
          {notice}
          {back && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setMessages(back.messages)
                setNext(back.next)
                go({ top: back.top })
                returnTo(null)
                report('')
              }}
            >
              返回阅读位置
            </Button>
          )}
          {notice && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                clearSource()
                report('')
              }}
            >
              关闭
            </Button>
          )}
        </div>
      )}
      <div className="transcript-flow">
        {(busy || error || next !== null) && (
          <div className="history-prepend">
            {error && (
              <div className="session-reader-notice">
                <p className="error" role="alert">
                  {error}
                </p>
                <Button variant="outline" size="sm" className="secondary" onClick={() => load(request.cursor)}>
                  重试
                </Button>
              </div>
            )}
            {busy && (
              <p className="session-reader-notice" role="status">
                正在读取会话内容…
              </p>
            )}
            {!busy && !error && next !== null && (
              <div className="session-reader-notice">
                <Button variant="outline" size="sm" className="secondary" onClick={() => load(next)}>
                  <ChevronUp size={14} /> 加载更早消息
                </Button>
              </div>
            )}
          </div>
        )}
        {groups.map(({ role, blocks }, index) =>
          role === 'activity' ? (
            <MessageActivity key={groups.length - index} blocks={blocks} />
          ) : (
            <article
              data-index={index}
              className={`session-message ${role}`}
              key={groups.length - index}
              aria-label={role === 'user' ? '用户' : '助手'}
            >
              <div className="message-excerpt" onMouseDown={(e) => e.preventDefault()}>
                <Button variant="outline" size="sm" onClick={(e) => extract(e, groups[index], false)}>
                  <BookmarkPlus size={13} />
                  摘到笔记
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  title="添加为待办"
                  onClick={(e) => extract(e, groups[index], true)}
                >
                  <ListPlus size={15} />
                </Button>
              </div>
              {blocks.map((block, blockIndex) => (
                <MessageMarkdown key={blockIndex} text={block.text} />
              ))}
            </article>
          ),
        )}
        {!busy && !error && !groups.length && (
          <p className="session-reader-notice">
            {finalOnly ? '这段会话暂无已确认的最终消息。' : '这段会话暂无可显示的内容。'}
          </p>
        )}
      </div>
    </div>
  )
})
