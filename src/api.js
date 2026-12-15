export const api = {
  list: () => window.desk.invoke('harness-list'),
  recent: () => window.desk.invoke('harness-recent'),
  more: (provider, cursor, search) => window.desk.invoke('harness-more', provider, cursor, search),
  read: (provider, id, cursor, finalOnly) => window.desk.invoke('harness-read', provider, id, cursor, finalOnly),
  inspect: (provider, id) => window.desk.invoke('harness-inspect', provider, id),
  copyRef: ref => window.desk.invoke('harness-copy-ref', ref),
  openLink: href => window.desk.invoke('harness-open-link', href)
}
