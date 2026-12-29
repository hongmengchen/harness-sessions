// Generated from OpenAPI by harness-core. Never send plugin requests over HTTP.
const order: Record<string, readonly string[]> = {
  "/harness-sessions/mode": ["enabled"],
  "/harness-sessions/list-view": ["view"],
  "/harness-sessions/note-auto-sort": ["enabled"],
  "/harness-sessions/session-content-default": ["enabled"],
  "/harness-sessions/note-pin": ["patch"],
  "/harness-sessions/hidden-sessions": ["action","key"],
  "/harness-sessions/harness-list": ["scope"],
  "/harness-sessions/harness-overview": [],
  "/harness-sessions/harness-recent": [],
  "/harness-sessions/harness-more": ["provider","cursor","search"],
  "/harness-sessions/harness-read": ["provider","id","cursor","finalOnly","direction"],
  "/harness-sessions/harness-inspect": ["provider","id","includeMessages"],
  "/harness-sessions/codex-hooks": ["action","options"],
  "/harness-sessions/claude-hooks": ["action","options"],
  "/harness-sessions/antigravity-hooks": ["action","options"],
  "/harness-sessions/harness-change": ["provider","id","action","updatedAt"],
  "/harness-sessions/harness-copy-ref": ["reference"],
  "/harness-sessions/harness-open-link": ["href"],
  "/harness-sessions/note-copy": ["text"],
  "/harness-sessions/note-copy-image": ["session","src","image"],
  "/harness-sessions/locate": ["provider","id"],
  "/harness-sessions/session.associations": [],
  "/harness-sessions/session.check": ["provider","id","updatedAt"],
  "/harness-sessions/session.signals": ["since"],
  "/harness-sessions/session.alerts": ["since"],
  "/harness-sessions/session.context": ["action","data"],
  "/harness-sessions/pet-selection": ["selection"],
  "/harness-sessions/notebook": ["action","session","payload"],
  "/harness-sessions/note-connect": ["action","session","payload"],
  "/harness-sessions/session.reminder": ["provider","id"],
  "/harness-sessions/session.announced": ["provider","id","revision"],
  "/harness-sessions/open-project": ["path","target"],
  "/harness-sessions/note-history": ["action","session","payload"],
  "/harness-sessions/auto-hide": ["patch"],
  "/harness-sessions/log-level": ["level"],
  "/harness-sessions/diagnostics": []
}

export function invokeIPC<T>(url: string, options: RequestInit): Promise<T> {
  if (!Object.hasOwn(order, url) || options.method !== 'POST') throw Error('Invalid plugin operation')
  const params: Record<string, unknown> = typeof options.body === 'string' ? JSON.parse(options.body) : {}
  const names = order[url]
  let length = names.length
  while (length && !Object.hasOwn(params, names[length - 1])) length--
  const args = names.slice(0, length).map(name => params[name] ?? null)
  const { desk } = window as Window & { desk?: { invoke(method: string, ...args: unknown[]): Promise<unknown> } }
  if (!desk) throw Error('请从桌面端打开此工具')
  return desk.invoke(url.slice(url.lastIndexOf('/') + 1), ...args) as Promise<T>
}
