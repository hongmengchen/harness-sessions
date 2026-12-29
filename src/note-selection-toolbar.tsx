import type { EditorView } from '@codemirror/view'
type ToolbarRect = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>
interface SelectionInfo {
  mode: string
  count: number
  multi: boolean
  from: number
  to: number
  startRect: ToolbarRect
  endRect: ToolbarRect
}
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { isolateHistory } from '@codemirror/commands'
import { Check, Copy, ListTodo, Undo2 } from 'lucide-react'
import { computeToolbarPosition, convertSelectionToTodos, selectionLineRange } from './note-selection-todo.mts'

/**
 * Floating selection toolbar for the note editor.
 * Follows Kubai Vibe Design Tips:
 * - 027 §2e: fast, non-overshooting container-first entrance with staggered buttons
 * - 026: viewport edge clamping, flip below when top space is tight, reposition on scroll/resize
 * - 004: continuous nested corner radii (outer 10px, padding 4px, inner 6px)
 */
export function NoteSelectionToolbar({
  viewRef,
  readOnly,
  tick,
}: {
  viewRef: React.RefObject<EditorView | null>
  readOnly: boolean
  tick: number
}) {
  const barRef = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<SelectionInfo | null>(null)
  const [coords, setCoords] = useState<ReturnType<typeof computeToolbarPosition> | null>(null)
  const [copied, setCopied] = useState(false)
  const dismissedRef = useRef('')
  const pointerSelectingRef = useRef(false)
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearSettleTimer = () => {
    if (settleTimerRef.current) {
      clearTimeout(settleTimerRef.current)
      settleTimerRef.current = null
    }
  }

  const measure = useCallback(() => {
    const view = viewRef.current
    if (!view || readOnly || view.composing || pointerSelectingRef.current) {
      setState(null)
      return
    }
    const sel = view.state.selection.main
    if (sel.empty) {
      dismissedRef.current = ''
      setState(null)
      return
    }
    const docText = view.state.doc.toString()
    const range = selectionLineRange(docText, sel.from, sel.to)
    if (!range) {
      setState(null)
      return
    }
    const sig = `${sel.from}:${sel.to}:${range.mode}`
    if (dismissedRef.current === sig) {
      setState(null)
      return
    }
    const startRect = view.coordsAtPos(sel.from)
    const endRect = view.coordsAtPos(sel.to, -1) || startRect
    if (!startRect || !endRect) {
      setState(null)
      return
    }
    const scrollerRect = view.scrollDOM.getBoundingClientRect()
    // Hide when the selected range scrolls outside the visible editor area.
    if (endRect.bottom < scrollerRect.top || startRect.top > scrollerRect.bottom) {
      setState(null)
      return
    }
    setState({
      mode: range.mode,
      count: range.convertibleCount,
      multi: range.nonEmptyCount > 1,
      from: sel.from,
      to: sel.to,
      startRect: {
        left: Math.min(startRect.left, endRect.left),
        top: Math.min(startRect.top, endRect.top),
        bottom: Math.max(startRect.bottom, endRect.bottom),
        right: Math.max(startRect.right, endRect.right),
      },
      endRect: {
        left: Math.min(startRect.left, endRect.left),
        top: Math.min(startRect.top, endRect.top),
        bottom: Math.max(startRect.bottom, endRect.bottom),
        right: Math.max(startRect.right, endRect.right),
      },
    })
  }, [viewRef, readOnly])

  useEffect(() => {
    if (!state) setCoords(null)
  }, [state])

  useEffect(() => {
    const view = viewRef.current
    if (!view || readOnly) {
      clearSettleTimer()
      setState(null)
      return
    }
    const sel = view.state.selection.main
    if (sel.empty) {
      clearSettleTimer()
      dismissedRef.current = ''
      setState(null)
      return
    }
    if (pointerSelectingRef.current) {
      clearSettleTimer()
      setState(null)
      return
    }
    // Wait briefly after keyboard/programmatic selection settles before revealing smoothly.
    clearSettleTimer()
    settleTimerRef.current = setTimeout(() => {
      settleTimerRef.current = null
      measure()
    }, 140)
    return clearSettleTimer
  }, [tick, readOnly, viewRef, measure])

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1400)
    return () => clearTimeout(timer)
  }, [copied])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const scroller = view.scrollDOM
    const onScrollOrResize = () => measure()
    const onPointerDown = () => {
      pointerSelectingRef.current = true
      clearSettleTimer()
      setState(null)
    }
    const onPointerUp = () => {
      if (!pointerSelectingRef.current) return
      pointerSelectingRef.current = false
      // Reveal smoothly right after mouse/touch selection finishes.
      clearSettleTimer()
      settleTimerRef.current = setTimeout(() => {
        settleTimerRef.current = null
        measure()
      }, 60)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && view.state.selection.main && !view.state.selection.main.empty) {
        const sel = view.state.selection.main
        const range = selectionLineRange(view.state.doc.toString(), sel.from, sel.to)
        if (range) dismissedRef.current = `${sel.from}:${sel.to}:${range.mode}`
        clearSettleTimer()
        setState(null)
      }
    }
    scroller.addEventListener('scroll', onScrollOrResize, { passive: true })
    window.addEventListener('resize', onScrollOrResize, { passive: true })
    view.dom.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
    view.dom.addEventListener('keydown', onKey)
    return () => {
      clearSettleTimer()
      scroller.removeEventListener('scroll', onScrollOrResize)
      window.removeEventListener('resize', onScrollOrResize)
      view.dom.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
      view.dom.removeEventListener('keydown', onKey)
    }
  }, [viewRef, measure])

  useLayoutEffect(() => {
    if (!state || !barRef.current) return
    const rect = barRef.current.getBoundingClientRect()
    const next = computeToolbarPosition({
      startRect: state.startRect,
      endRect: state.endRect,
      toolbarWidth: rect.width || 168,
      toolbarHeight: rect.height || 36,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    })
    setCoords((prev) =>
      prev && prev.left === next.left && prev.top === next.top && prev.placement === next.placement ? prev : next,
    )
  }, [state])

  if (!state || readOnly) return null

  const applyConvert = () => {
    const view = viewRef.current
    if (!view || readOnly) return
    const sel = view.state.selection.main
    const result = convertSelectionToTodos(view.state.doc.toString(), sel.from, sel.to)
    if (!result) return
    dismissedRef.current = ''
    view.dispatch({
      changes: { from: result.from, to: result.to, insert: result.insert },
      selection: { anchor: result.selectionFrom, head: result.selectionTo },
      userEvent: 'input.format.task',
      annotations: isolateHistory.of('full'),
    })
    view.focus()
  }

  const copySelection = async () => {
    const view = viewRef.current
    if (!view) return
    const sel = view.state.selection.main
    if (sel.empty) return
    const text = view.state.sliceDoc(sel.from, sel.to)
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
    } catch {
      // Fallback ignored if clipboard permission is unavailable inside iframe.
    }
  }

  const isUnwrap = state.mode === 'unwrap'
  const actionLabel = isUnwrap
    ? state.multi
      ? `还原为文本 · ${state.count}`
      : '还原为文本'
    : state.multi
      ? `转为待办 · ${state.count}`
      : '转为待办'

  const style: React.CSSProperties = coords
    ? { left: coords.left + 'px', top: coords.top + 'px' }
    : { left: '-9999px', top: '-9999px', visibility: 'hidden' }

  return createPortal(
    <div
      ref={barRef}
      className={'note-selection-toolbar' + (coords ? ' is-ready' : '')}
      data-placement={coords?.placement || 'above'}
      role="toolbar"
      aria-label="选中文本操作"
      style={style}
      onMouseDown={(e) => e.preventDefault()}
    >
      <button
        type="button"
        className="note-sel-action note-sel-primary"
        onClick={applyConvert}
        title={isUnwrap ? '将选中的待办还原为普通文本（可撤销）' : '将选中的内容一键转为待办任务（可撤销）'}
      >
        {isUnwrap ? <Undo2 size={14} aria-hidden="true" /> : <ListTodo size={14} aria-hidden="true" />}
        <span>{actionLabel}</span>
      </button>
      <span className="note-sel-divider" aria-hidden="true" />
      <button
        type="button"
        className="note-sel-action"
        onClick={copySelection}
        aria-label={copied ? '已复制' : '复制选中文本'}
        title={copied ? '已复制' : '复制选中文本'}
      >
        {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
        <span>{copied ? '已复制' : '复制'}</span>
      </button>
    </div>,
    document.body,
  )
}
