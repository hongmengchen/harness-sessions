// A hidden HD view can start at width zero. The host's splitter clamps and
// saves that temporary size; restore the original preference once laid out.
export function restoreInitialSidebarWidth(win: Window & typeof globalThis) {
  if (win.innerWidth >= 480) return
  const key = 'desk.sidebar',
    saved = win.localStorage.getItem(key),
    parsed = Number(saved)
  const preferred = saved !== null && Number.isFinite(parsed) && parsed >= 215 ? parsed : 360
  let active = true,
    timer: number,
    attempts = 0
  function cleanup() {
    if (!active) return
    active = false
    win.removeEventListener('resize', ready)
    win.removeEventListener('storage', storage)
    win.document.removeEventListener('pointerdown', manual, true)
    win.document.removeEventListener('keydown', manual, true)
    win.clearTimeout(timer)
  }
  function manual(event: Event) {
    if ((event.target as Element | null)?.closest?.('[aria-label="调整侧栏宽度"]')) cleanup()
  }
  function storage(event: StorageEvent) {
    if (event.key === key) cleanup()
  }
  function ready() {
    if (win.innerWidth < 480) return
    const current = win.localStorage.getItem(key)
    // A different value may come from another window or a deliberate resize.
    if (current !== null && current !== '215' && current !== saved) {
      cleanup()
      return
    }
    cleanup()
    win.localStorage.setItem(key, String(preferred))
    // Let the existing host splitter clamp the width and move its handle.
    win.dispatchEvent(new win.Event('resize'))
  }
  // Some HD versions size the view without emitting a renderer resize event.
  // Keep checking while hidden, with a slower interval after the initial load.
  function poll() {
    ready()
    if (active) timer = win.setTimeout(poll, attempts++ < 10 ? 200 : 2000)
  }
  win.addEventListener('resize', ready)
  win.addEventListener('storage', storage)
  win.document.addEventListener('pointerdown', manual, true)
  win.document.addEventListener('keydown', manual, true)
  timer = win.setTimeout(poll, 200)
  return cleanup
}
