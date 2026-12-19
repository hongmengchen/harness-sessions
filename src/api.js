// Electron rejects with Error objects, Tauri can reject with a plain string.
export function ipcMessage(error) {
  return String(error?.message ?? error ?? '操作失败').replace(/^Error invoking remote method '[^']+': Error: /, '')
}

export const api = {
  list: archived => window.desk.invoke('harness-list', archived ? 'archived' : 'active'),
  overview: () => window.desk.invoke('harness-overview'),
  recent: () => window.desk.invoke('harness-recent'),
  more: (provider, cursor, search) => window.desk.invoke('harness-more', provider, cursor, search),
  read: (provider, id, cursor, finalOnly) => window.desk.invoke('harness-read', provider, id, cursor, finalOnly, 'latest'),
  change: (session, action) => window.desk.invoke('harness-change', session.provider, session.id, action, session.updatedAt),
  inspect: (provider, id) => window.desk.invoke('harness-inspect', provider, id),
  copyRef: ref => window.desk.invoke('harness-copy-ref', ref),
  openLink: href => window.desk.invoke('harness-open-link', href)
}
