// Animate only uniquely identifiable rows; ambiguous labels stay still.
function rows(root: HTMLElement) {
  const found = new Map<string, Element>(),
    duplicates = new Set<string>()
  for (const input of root.querySelectorAll('.note-task>input,.cm-task-checkbox,.note-task-reopen')) {
    const label = (input.getAttribute('aria-label') || '').replace(/^(取消完成 |完成 |已取消，恢复为未完成 )/, '')
    const row = input.closest('.note-task,.cm-line')
    if (!label || !row) continue
    if (found.has(label)) duplicates.add(label)
    else found.set(label, row)
  }
  for (const label of duplicates) found.delete(label)
  return found
}
export function captureTaskMotion(root: HTMLElement | null) {
  if (!root || matchMedia('(prefers-reduced-motion: reduce)').matches) return () => {}
  const before = new Map([...rows(root)].map(([key, row]) => [key, row.getBoundingClientRect().top]))
  return () =>
    requestAnimationFrame(() => {
      if (!root.isConnected) return
      for (const [key, row] of rows(root)) {
        const start = before.get(key)
        if (start === undefined) continue
        const delta = start - row.getBoundingClientRect().top
        if (Math.abs(delta) > 1 && Math.abs(delta) < 600)
          row.animate([{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }], {
            duration: 200,
            easing: 'cubic-bezier(.2,.75,.2,1)',
          })
      }
    })
}
