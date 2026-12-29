const TASK_LINE_RE = /^([ \t]*)(?:[-+*]|\d+[.)])[ \t]+\[[ xX-]\](?=[ \t]|$)[ \t]?(.*)$/
const LIST_LINE_RE = /^([ \t]*)(?:[-+*]|\d+[.)])[ \t]+(.*)$/
const INDENT_RE = /^([ \t]*)(.*)$/

/**
 * Compute the full line range covered by a selection [from, to] in docText.
 * Excludes a trailing empty line when `to` sits exactly at column 0 of the next line.
 */
export function selectionLineRange(docText: string, from: number, to: number) {
  const len = docText.length
  const a = Math.max(0, Math.min(len, from))
  const b = Math.max(a, Math.min(len, to))
  if (a === b) return null
  const effectiveEnd = b > a && docText[b - 1] === '\n' ? b - 1 : b
  const start = docText.lastIndexOf('\n', a - 1) + 1
  const nextNl = docText.indexOf('\n', effectiveEnd)
  const end = nextNl === -1 ? len : nextNl
  const text = docText.slice(start, end)
  const lines = text.split('\n')
  const nonEmpty = lines.filter((line) => line.trim().length > 0)
  if (!nonEmpty.length) return null
  const allTasks = nonEmpty.every((line) => TASK_LINE_RE.test(line))
  const convertibleCount = allTasks ? nonEmpty.length : nonEmpty.filter((line) => !TASK_LINE_RE.test(line)).length
  return {
    from: start,
    to: end,
    lines,
    nonEmptyCount: nonEmpty.length,
    convertibleCount,
    allTasks,
    mode: allTasks ? 'unwrap' : 'todo',
  }
}

/**
 * Convert selected lines to Markdown task items (`- [ ] ...`), or unwrap them
 * back to plain text when every non-empty selected line is already a task item.
 */
export function convertSelectionToTodos(docText: string, from: number, to: number) {
  const range = selectionLineRange(docText, from, to)
  if (!range) return null
  const nextLines = range.lines.map((line) => {
    if (!line.trim()) return line
    if (range.allTasks) {
      const m = TASK_LINE_RE.exec(line)
      return m ? `${m[1]}${m[2]}` : line
    }
    if (TASK_LINE_RE.test(line)) return line
    const listMatch = LIST_LINE_RE.exec(line)
    if (listMatch) return `${listMatch[1]}- [ ] ${listMatch[2]}`
    const indentMatch = INDENT_RE.exec(line)
    if (!indentMatch) return line
    return `${indentMatch[1]}- [ ] ${indentMatch[2]}`
  })
  const insert = nextLines.join('\n')
  if (insert === docText.slice(range.from, range.to)) return null
  return {
    from: range.from,
    to: range.to,
    insert,
    selectionFrom: range.from,
    selectionTo: range.from + insert.length,
    mode: range.mode,
    count: range.convertibleCount,
  }
}

/**
 * Compute viewport-clamped toolbar coordinates (Kubai 026 overlay avoidance):
 * - 8px gap from selection
 * - prefer above; flip below when top room is insufficient
 * - keep 16px margin from all viewport edges
 */
export function computeToolbarPosition({
  startRect,
  endRect,
  toolbarWidth,
  toolbarHeight,
  viewportWidth,
  viewportHeight,
  gap = 8,
  padding = 16,
}: {
  startRect: Pick<DOMRect, 'top' | 'left'>
  endRect: Pick<DOMRect, 'bottom' | 'right'>
  toolbarWidth: number
  toolbarHeight: number
  viewportWidth: number
  viewportHeight: number
  gap?: number
  padding?: number
}) {
  const anchorCenterX = (startRect.left + endRect.right) / 2
  const rawLeft = anchorCenterX - toolbarWidth / 2
  const maxLeft = Math.max(padding, viewportWidth - toolbarWidth - padding)
  const left = Math.round(Math.max(padding, Math.min(maxLeft, rawLeft)))

  const aboveTop = startRect.top - toolbarHeight - gap
  const belowTop = endRect.bottom + gap
  const fitsAbove = aboveTop >= padding
  const fitsBelow = belowTop + toolbarHeight <= viewportHeight - padding

  let placement: 'above' | 'below' = 'above'
  let top = aboveTop
  if (!fitsAbove && fitsBelow) {
    placement = 'below'
    top = belowTop
  } else if (!fitsAbove && !fitsBelow) {
    placement = 'below'
    top = Math.max(padding, Math.min(viewportHeight - toolbarHeight - padding, belowTop))
  }
  return { left, top: Math.round(top), placement }
}
