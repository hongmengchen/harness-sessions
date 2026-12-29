import type { Session } from '../v2/api/client'
import { invoke } from '../v2/api'
// Electron rejects with Error objects, Tauri can reject with a plain string.
export function ipcMessage(error: unknown) {
  return String((error instanceof Error ? error.message : error) ?? '操作失败').replace(
    /^Error invoking remote method '[^']+': Error: /,
    '',
  )
}

export const api = {
  list: (archived = false) => invoke('harness-list', archived ? 'archived' : 'active'),
  overview: () => invoke('harness-overview'),
  recent: () => invoke('harness-recent'),
  more: (provider: string, cursor: number | null, search?: string) =>
    invoke('harness-more', provider, cursor, search),
  read: (provider: string, id: string, cursor: number | null, finalOnly: boolean) =>
    invoke('harness-read', provider, id, cursor, finalOnly, 'latest'),
  change: (session: Session, action: string) =>
    invoke('harness-change', session.provider, session.id, action, session.updatedAt),
  inspect: async (provider: string, id: string) => {
    // Do not retain a transcript in the status cache, including with older workers.
    const { live, revision, process, turn, worktree, recordedBranch } = await invoke(
      'harness-inspect',
      provider,
      id,
      false,
    )
    return { live, revision, process, turn, worktree, recordedBranch }
  },
  copyRef: (ref: string) => invoke('harness-copy-ref', ref),
  openLink: (href: string) => invoke('harness-open-link', href),
}
