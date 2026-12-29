import type { Edit, Group, Row } from '../electron/note-markdown.mjs'
type Side = 'before' | 'after'
type MarkerRow = Row & { marker: number }
type Rect = Pick<DOMRect, 'top' | 'left' | 'right' | 'bottom'>
type Bounds = Rect & { row: MarkerRow; el: HTMLElement }
type Sorting = {
  read: () => string
  apply: (edit: Edit, body: string) => void
  openStatus?: (handle: HTMLElement, marker: number) => void
  rect?: (row: MarkerRow, handle: HTMLElement, element: HTMLElement) => Rect | null | undefined
}
type Drag = {
  marker: number
  body: string
  group: Group
  target: { marker: number; side: Side } | null
  invalid?: boolean
}
type Press = {
  marker: number
  body: string
  handle: HTMLElement
  id: number
  x: number
  y: number
  timer?: ReturnType<typeof setTimeout>
}
const hasMarker = (row: Row): row is MarkerRow => row.marker !== null
import { invoke } from '../v2/api'
import { moveTask, taskContent, taskGroups } from '../electron/note-markdown.mjs'

const HOLD_MS = 700,
  HOLD_MOVE = 8

export function sortableMarkers(body: string) {
  return new Set(
    taskGroups(body)
      .filter((group) => group.rows.filter(hasMarker).length > 1)
      .flatMap((group) => group.rows.map((row) => row.marker).filter(Number.isInteger)),
  )
}

// A handle lives inside a Markdown widget (or a rendered list item), so keep
// dragging independent of React's layout and let the caller commit one edit.
export function installTaskSorting(root: HTMLElement | null, { read, apply, rect, openStatus }: Sorting) {
  if (!root) return
  const host = root
  const doc = host.ownerDocument
  const live = doc.createElement('div')
  live.className = 'note-sort-live'
  live.setAttribute('aria-live', 'polite')
  doc.body.append(live)
  let drag: Drag | null = null,
    indicator: HTMLDivElement | null = null,
    ghost: HTMLDivElement | null = null,
    decorated: HTMLElement[] = []
  let press: Press | null = null,
    clickTarget: HTMLElement | null = null,
    feedback: HTMLDivElement | null = null,
    feedbackTimer: ReturnType<typeof setTimeout> | undefined,
    disposed = false
  const announce = (text: string) => {
    live.textContent = ''
    requestAnimationFrame(() => {
      live.textContent = text
    })
  }
  const handleFor = (marker: number) => host.querySelector<HTMLElement>('[data-note-task="' + marker + '"]')
  const rowFor = (handle: HTMLElement | null) => handle?.closest<HTMLElement>('.cm-line, li.note-task')
  const targetHandle = (event: Event) =>
    event.target instanceof Element ? event.target.closest<HTMLElement>('[data-note-task]') : null
  function cancelPress() {
    if (!press) return
    clearTimeout(press.timer)
    press.handle.removeAttribute('data-holding')
    press = null
  }
  function showCopyStatus(handle: HTMLElement, message: string, failed = false) {
    if (disposed || !handle.isConnected) return
    announce(message)
    clearTimeout(feedbackTimer)
    feedback?.remove()
    feedback = doc.createElement('div')
    feedback.className = 'note-copy-feedback'
    feedback.dataset.failed = String(failed)
    feedback.setAttribute('aria-hidden', 'true')
    feedback.textContent = message
    doc.body.append(feedback)
    const bounds = handle.getBoundingClientRect(),
      width = feedback.getBoundingClientRect().width
    const left = bounds.left - width - 8 >= 4 ? bounds.left - width - 8 : bounds.right + 8
    feedback.style.left = Math.max(4, Math.min(innerWidth - width - 4, left)) + 'px'
    feedback.style.top = Math.max(4, Math.min(innerHeight - 32, bounds.top - 2)) + 'px'
    feedbackTimer = setTimeout(() => {
      feedback?.remove()
      feedback = null
    }, 2000)
  }
  async function copyTask(handle: HTMLElement, marker: number, body: string) {
    if (disposed || !handle.isConnected || !handle.getClientRects().length) return
    if (read() !== body) {
      showCopyStatus(handle, '笔记已变化，请重新操作', true)
      return
    }
    try {
      const text = taskContent(body, marker)
      if (!text?.trim()) {
        showCopyStatus(handle, '待办内容为空', true)
        return
      }
      await invoke('note-copy', text)
      showCopyStatus(handle, '已复制待办')
    } catch {
      showCopyStatus(handle, '复制失败，请重试', true)
    }
  }
  function down(event: PointerEvent) {
    clickTarget = null
    if (event.button !== 0 || event.isPrimary === false || drag) return
    const handle = targetHandle(event)
    if (!handle || !host.contains(handle)) return
    cancelPress()
    const marker = Number(handle.dataset.noteTask),
      body = read()
    if (!Number.isSafeInteger(marker)) return
    press = { handle, marker, body, id: event.pointerId, x: event.clientX, y: event.clientY }
    handle.dataset.holding = 'true'
    const current = press
    current.timer = setTimeout(() => {
      if (press !== current) return
      current.handle.removeAttribute('data-holding')
      press = null
      void copyTask(current.handle, current.marker, current.body)
    }, HOLD_MS)
  }
  function move(event: PointerEvent) {
    if (
      press &&
      event.pointerId === press.id &&
      Math.hypot(event.clientX - press.x, event.clientY - press.y) > HOLD_MOVE
    )
      cancelPress()
  }
  function up(event: PointerEvent) {
    if (!press || event.pointerId !== press.id) return
    if (
      event.type === 'pointerup' && targetHandle(event) === press.handle &&
      Math.hypot(event.clientX - press.x, event.clientY - press.y) <= HOLD_MOVE && read() === press.body
    ) clickTarget = press.handle
    cancelPress()
  }
  // A browser can still emit click after a long press or a cancelled drag.
  // Only a short, stationary press or an assistive click opens the menu.
  function click(event: MouseEvent) {
    const handle = targetHandle(event)
    if (!openStatus || !handle || !host.contains(handle)) return
    event.preventDefault()
    event.stopPropagation()
    const activate = !drag && (event.detail === 0 || handle === clickTarget)
    clickTarget = null
    if (activate) openStatus(handle, Number(handle.dataset.noteTask))
  }
  function out(event: PointerEvent) {
    if (press && event.pointerId === press.id && !event.relatedTarget) cancelPress()
  }
  function visibility() {
    if (doc.hidden) cancelPress()
  }
  function contextMenu(event: MouseEvent) {
    if (press && targetHandle(event) === press.handle) {
      event.preventDefault()
      event.stopPropagation()
    }
  }
  function clearVisual(removeIndicator = true) {
    for (const el of decorated) {
      el.classList.remove('note-sort-source', 'note-sort-ripple')
      el.style.removeProperty('--sort-shift')
      el.style.removeProperty('--sort-delay')
    }
    decorated = []
    if (removeIndicator) {
      indicator?.remove()
      indicator = null
    }
  }
  function clear() {
    clearVisual()
    ghost?.remove()
    ghost = null
    drag = null
  }
  function focus(marker: number) {
    requestAnimationFrame(() => handleFor(marker)?.focus({ preventScroll: true }))
  }
  function placeGhost(event: DragEvent) {
    if (!ghost) return
    ghost.hidden = false
    const box = ghost.getBoundingClientRect(),
      width = box.width || 180
    const x = Math.max(4, Math.min(innerWidth - width - 4, event.clientX - width - 14))
    const y = Math.max(4, Math.min(innerHeight - box.height - 4, event.clientY - 14))
    ghost.style.setProperty('--ghost-x', Math.round(x) + 'px')
    ghost.style.setProperty('--ghost-y', Math.round(y) + 'px')
  }
  function commit(body: string, source: number, target: number, side: Side) {
    if (read() !== body) {
      announce('笔记已变化，请重新拖动')
      return false
    }
    const result = moveTask(body, source, target, side)
    if (!result) {
      announce('任务无法安全移动，请检查列表格式')
      return false
    }
    apply(result, body)
    announce('任务顺序已调整')
    focus(result.marker)
    return true
  }
  function key(event: KeyboardEvent) {
    const handle = targetHandle(event)
    if (!handle || !host.contains(handle) || event.isComposing) return
    if (
      (event.key === 'Enter' || event.key === ' ') &&
      !event.repeat &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      event.preventDefault()
      event.stopPropagation()
      cancelPress()
      const marker = Number(handle.dataset.noteTask)
      if (event.key === ' ' && openStatus) openStatus(handle, marker)
      else void copyTask(handle, marker, read())
      return
    }
    if (!handle.draggable || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
    const marker = Number(handle.dataset.noteTask),
      body = read()
    const group = taskGroups(body).find((g) => g.rows.some((r) => r.marker === marker))
    if (!group) return
    const tasks = group.rows.filter(hasMarker),
      index = tasks.findIndex((row) => row.marker === marker)
    const next = tasks[index + (event.key === 'ArrowUp' ? -1 : 1)]
    event.preventDefault()
    event.stopPropagation()
    if (!next) {
      announce('已经是列表的' + (event.key === 'ArrowUp' ? '第一项' : '最后一项'))
      return
    }
    commit(body, marker, next.marker, event.key === 'ArrowUp' ? 'before' : 'after')
  }
  function start(event: DragEvent) {
    cancelPress()
    const handle = targetHandle(event)
    if (!handle || !host.contains(handle)) return
    const marker = Number(handle.dataset.noteTask),
      body = read()
    const group = taskGroups(body).find((g) => g.rows.some((row) => row.marker === marker))
    if (!group || !event.dataTransfer) {
      event.preventDefault()
      return
    }
    clear()
    const row = group.rows.find((row) => row.marker === marker)
    if (!row) return
    drag = { marker, body, group, target: null }
    event.stopPropagation()
    event.dataTransfer.effectAllowed = 'move'
    // Do not put note content into the system drag payload.
    event.dataTransfer.setData('application/x-harness-note-task', '1')
    ghost = doc.createElement('div')
    ghost.className = 'note-sort-ghost'
    ghost.textContent = row.label || '待办任务'
    doc.body.append(ghost)
    placeGhost(event)
    const blank = doc.createElement('canvas')
    blank.width = blank.height = 1
    event.dataTransfer.setDragImage(blank, 0, 0)
    const source = rowFor(handle)
    if (source) {
      source.classList.add('note-sort-source')
      decorated.push(source)
    }
    announce('正在移动任务，按 Escape 取消')
  }
  function bounds(row: MarkerRow) {
    const handle = handleFor(row.marker),
      el = rowFor(handle)
    if (!handle || !el) return null
    const r = rect?.(row, handle, el) || el.getBoundingClientRect()
    if (!r) return null
    const shift = Number.parseFloat(el.style.getPropertyValue('--sort-shift')) || 0
    return { row, el, top: r.top - shift, bottom: r.bottom - shift, left: r.left, right: r.right }
  }
  function show(target: Bounds, side: Side, entries: Bounds[]) {
    if (!drag) return
    const sourceMarker = drag.marker
    const sourceIndex = drag.group.rows.findIndex((row) => row.marker === sourceMarker)
    const index = drag.group.rows.findIndex((row) => row.marker === target.row.marker)
    const gap = index + (side === 'after' ? 1 : 0)
    if (gap === sourceIndex || gap === sourceIndex + 1) {
      clearVisual()
      drag.target = null
      return
    }
    if (drag.target?.marker === target.row.marker && drag.target.side === side) return
    clearVisual(false)
    const original = rowFor(handleFor(drag.marker))
    if (original) {
      original.classList.add('note-sort-source')
      decorated.push(original)
    }
    drag.target = { marker: target.row.marker, side }
    if (!indicator) {
      indicator = doc.createElement('div')
      indicator.className = 'note-sort-indicator'
      doc.body.append(indicator)
    }
    const edge = side === 'before' ? target.top : target.bottom
    indicator.style.setProperty('--sort-x', Math.round(target.left) + 'px')
    indicator.style.setProperty('--sort-y', Math.round(edge) + 'px')
    indicator.style.setProperty('--sort-width', Math.max(28, Math.round(target.right - target.left)) + 'px')
    // Subtle transform-only displacement keeps the editable document stable.
    for (const entry of entries) {
      const i = drag.group.rows.findIndex((row) => row.marker === entry.row.marker)
      if (i === sourceIndex) continue
      const distance = Math.abs(i - index),
        amount = 8 * Math.pow(0.7, distance)
      entry.el.style.setProperty('--sort-shift', (i < gap ? -amount : amount).toFixed(1) + 'px')
      entry.el.style.setProperty('--sort-delay', Math.min(96, 24 * distance) + 'ms')
      entry.el.classList.add('note-sort-ripple')
      decorated.push(entry.el)
    }
  }
  function over(event: DragEvent) {
    if (!drag) return
    if (read() !== drag.body) {
      clear()
      announce('笔记已变化，请重新拖动')
      return
    }
    placeGhost(event)
    const hovered =
      event.target instanceof Element ? event.target.closest<HTMLElement>('.cm-line, li.note-task') : null
    const hoveredMarker = hovered?.matches('li.note-task')
      ? Number(hovered.dataset.task) - 1
      : Number(hovered?.querySelector<HTMLElement>('.cm-task-widget')?.dataset.noteTaskItem)
    if (Number.isInteger(hoveredMarker) && !drag.group.rows.some((row) => row.marker === hoveredMarker)) {
      if (!drag.invalid) announce('只能在同一列表、同一级内排序')
      drag.invalid = true
      clearVisual()
      drag.target = null
      return
    }
    drag.invalid = false
    const entries = drag.group.rows
      .filter(hasMarker)
      .map(bounds)
      .filter((entry): entry is Bounds => entry !== null)
    const frame = host.getBoundingClientRect()
    if (
      !entries.length ||
      event.clientX < frame.left ||
      event.clientX > frame.right ||
      event.clientY < entries[0].top - 12 ||
      event.clientY > entries.at(-1)!.bottom + 12
    ) {
      clearVisual()
      drag.target = null
      return
    }
    const scroll = host.querySelector('.cm-scroller') || host.closest('.note-scroll')
    if (scroll) {
      const area = scroll.getBoundingClientRect()
      if (event.clientY < area.top + 24) scroll.scrollTop -= 12
      else if (event.clientY > area.bottom - 24) scroll.scrollTop += 12
    }
    const target = entries.reduce((best, item) =>
      Math.abs(event.clientY - (item.top + item.bottom) / 2) <
      Math.abs(event.clientY - (best.top + best.bottom) / 2)
        ? item
        : best,
    )
    const side = event.clientY < (target.top + target.bottom) / 2 ? 'before' : 'after'
    event.preventDefault()
    event.stopPropagation()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
    show(target, side, entries)
  }
  function drop(event: DragEvent) {
    if (!drag) return
    event.preventDefault()
    event.stopPropagation()
    const { body, marker, target } = drag
    clear()
    if (target) commit(body, marker, target.marker, target.side)
  }
  function leave(event: DragEvent) {
    if (
      drag &&
      event.relatedTarget &&
      (!(event.relatedTarget instanceof Node) || !host.contains(event.relatedTarget))
    ) {
      clearVisual()
      drag.target = null
    }
  }
  function outside(event: DragEvent) {
    if (drag && (!(event.target instanceof Node) || !host.contains(event.target))) {
      clearVisual()
      drag.target = null
      if (ghost) ghost.hidden = true
    }
  }
  function escape(event: KeyboardEvent) {
    if (press && event.key === 'Escape') {
      event.stopPropagation()
      cancelPress()
      announce('已取消复制')
      return
    }
    if (drag && event.key === 'Escape') {
      event.stopPropagation()
      clear()
      announce('已取消移动')
    }
  }
  host.addEventListener('pointerdown', down, true)
  host.addEventListener('click', click, true)
  host.addEventListener('contextmenu', contextMenu, true)
  host.addEventListener('keydown', key, true)
  host.addEventListener('dragstart', start, true)
  host.addEventListener('dragover', over, true)
  host.addEventListener('dragleave', leave, true)
  host.addEventListener('drop', drop, true)
  doc.addEventListener('dragend', clear, true)
  doc.addEventListener('dragover', outside, true)
  doc.addEventListener('keydown', escape, true)
  doc.addEventListener('pointermove', move, true)
  doc.addEventListener('pointerout', out, true)
  doc.addEventListener('pointerup', up, true)
  doc.addEventListener('pointercancel', up, true)
  doc.addEventListener('visibilitychange', visibility)
  doc.defaultView?.addEventListener('blur', cancelPress)
  return () => {
    disposed = true
    cancelPress()
    clear()
    clearTimeout(feedbackTimer)
    feedback?.remove()
    live.remove()
    host.removeEventListener('pointerdown', down, true)
    host.removeEventListener('click', click, true)
    host.removeEventListener('contextmenu', contextMenu, true)
    host.removeEventListener('keydown', key, true)
    host.removeEventListener('dragstart', start, true)
    host.removeEventListener('dragover', over, true)
    host.removeEventListener('dragleave', leave, true)
    host.removeEventListener('drop', drop, true)
    doc.removeEventListener('dragend', clear, true)
    doc.removeEventListener('dragover', outside, true)
    doc.removeEventListener('keydown', escape, true)
    doc.removeEventListener('pointermove', move, true)
    doc.removeEventListener('pointerout', out, true)
    doc.removeEventListener('pointerup', up, true)
    doc.removeEventListener('pointercancel', up, true)
    doc.removeEventListener('visibilitychange', visibility)
    doc.defaultView?.removeEventListener('blur', cancelPress)
  }
}
