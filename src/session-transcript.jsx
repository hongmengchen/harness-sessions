import React, { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Activity, ChevronUp, ChevronRight, FileCode2 } from 'lucide-react'

import { api } from './api.js'
const markdownPlugins = [remarkGfm]

function MessageLink({ href, children }) {
  const [failed, setFailed] = useState(false)
  const fragment = href?.startsWith('#')
  if (!fragment && !/^https?:\/\//i.test(href || '')) return <span>{children}</span>

  function follow(event) {
    event.preventDefault()
    if (fragment) {
      document.getElementById(href.slice(1))?.scrollIntoView({ block: 'nearest' })
    } else {
      api.openLink(href).then(() => setFailed(false), () => setFailed(true))
    }
  }

  return <><a href={href} onClick={follow}>{children}</a>{failed && <span className="message-link-error" role="status">链接无法打开</span>}</>
}

const markdownComponents = {
  a: MessageLink,
  img: ({ alt }) => <span className="message-attachment">图片附件{alt ? ` · ${alt}` : ''}</span>,
  table: ({ children }) => <div className="message-table"><table>{children}</table></div>
}

function MessageMarkdown({ text }) {
  return <div className="session-markdown"><Markdown skipHtml remarkPlugins={markdownPlugins} components={markdownComponents}>{text}</Markdown></div>
}

function ActivityBlock({ block }) {
  const [expanded, setExpanded] = useState(false)
  if (!block.label) return <MessageMarkdown text={block.text}/>
  if (!block.text) return <div className="activity-label">{block.label}</div>
  return <details className="activity-block" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary title={block.label}>
      {block.kind === 'diff' ? <FileCode2 size={14}/> : <ChevronRight size={14}/>}
      <span>{block.label}</span>
    </summary>
    {expanded && <pre>{block.text}</pre>}
  </details>
}

function MessageActivity({ blocks }) {
  const [visited, setVisited] = useState(false)
  return <details className="message-activity" onToggle={event => { if (event.currentTarget.open) setVisited(true) }}>
    <summary><Activity size={15}/><span>过程记录</span><span className="activity-count">{blocks.length} 项</span><ChevronRight size={15} className="activity-arrow"/></summary>
    {visited && <div className="message-activity-body">{blocks.map((block, index) => <ActivityBlock key={index} block={block}/>)}</div>}
  </details>
}

function transcriptGroups(messages) {
  const groups = []
  for (const message of messages) {
    const blocks = message.blocks.filter(block => block.text || block.label)
    if (!blocks.length) continue
    const previous = groups.at(-1)
    if (message.role === 'activity' && previous?.role === 'activity') previous.blocks.push(...blocks)
    else groups.push({ role: message.role, blocks })
  }
  return groups
}

export default memo(function Transcript({ provider, id, finalOnly }) {
  const viewport=useRef(null)
  const anchor=useRef(null)
  const [request, setRequest] = useState({ cursor: null })
  const [next, setNext] = useState(null)
  const [messages, setMessages] = useState([])
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    api.read(provider, id, request.cursor, finalOnly).then(page => {
      if (!active) return
      const el=viewport.current
      anchor.current=request.cursor===null ? 'bottom' : el.scrollHeight-el.scrollTop
      setMessages(previous => request.cursor === null ? page.messages : [...page.messages, ...previous])
      setNext(page.cursor === request.cursor ? null : page.cursor)
    }).catch(failure => {
      if (active) setError(failure.message.replace(/^Error invoking remote method '[^']+': Error: /, ''))
    }).finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [provider, id, request, finalOnly])

  useLayoutEffect(()=>{
    if(busy || anchor.current===null)return
    const el=viewport.current
    el.scrollTop=anchor.current==='bottom' ? el.scrollHeight : el.scrollHeight-anchor.current
    anchor.current=null
  },[messages,busy])

  function load(cursor) {
    setBusy(true)
    setError('')
    setRequest({ cursor })
  }

  const groups = transcriptGroups(messages)
  return <div ref={viewport} className="session-reader-scroll" tabIndex={0} aria-label="会话消息" aria-busy={busy}>
    <div className="transcript-flow">
      {(busy || error || next!==null) && <div className="history-prepend">
      {error && <div className="session-reader-notice"><p className="error" role="alert">{error}</p><button className="secondary" onClick={() => load(request.cursor)}>重试</button></div>}
      {busy && <p className="session-reader-notice" role="status">正在读取会话内容…</p>}
      {!busy && !error && next !== null && <div className="session-reader-notice"><button className="secondary" onClick={() => load(next)}><ChevronUp size={14}/> 加载更早消息</button></div>}
      </div>}
      {groups.map(({ role, blocks }, index) => role === 'activity'
        ? <MessageActivity key={groups.length-index} blocks={blocks}/>
        : <article className={`session-message ${role}`} key={groups.length-index} aria-label={role === 'user' ? '用户' : '助手'}>
          {blocks.map((block, blockIndex) => <MessageMarkdown key={blockIndex} text={block.text}/>)}
        </article>)}
      {!busy && !error && !groups.length && <p className="session-reader-notice">{finalOnly ? '这段会话暂无已确认的最终消息。' : '这段会话暂无可显示的内容。'}</p>}
    </div>
  </div>
})
