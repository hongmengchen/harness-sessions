// Generated from OpenAPI by harness-core. Keep positional IPC callers type-safe.
import * as client from './client'
export const operations = {
  "mode": (enabled?: Parameters<typeof client.callMode>[0]["enabled"]) => client.callMode({ enabled }),
  "list-view": (view?: Parameters<typeof client.callListView>[0]["view"]) => client.callListView({ view }),
  "note-auto-sort": (enabled?: Parameters<typeof client.callNoteAutoSort>[0]["enabled"]) => client.callNoteAutoSort({ enabled }),
  "session-content-default": (enabled?: Parameters<typeof client.callSessionContentDefault>[0]["enabled"]) => client.callSessionContentDefault({ enabled }),
  "note-pin": (patch?: Parameters<typeof client.callNotePin>[0]["patch"]) => client.callNotePin({ patch }),
  "hidden-sessions": (action?: Parameters<typeof client.callHiddenSessions>[0]["action"], key?: Parameters<typeof client.callHiddenSessions>[0]["key"]) => client.callHiddenSessions({ action, key }),
  "harness-list": (scope: Parameters<typeof client.callHarnessList>[0]["scope"]) => client.callHarnessList({ scope }),
  "harness-overview": () => client.callHarnessOverview(),
  "harness-recent": () => client.callHarnessRecent(),
  "harness-more": (provider: Parameters<typeof client.callHarnessMore>[0]["provider"], cursor: Parameters<typeof client.callHarnessMore>[0]["cursor"], search?: Parameters<typeof client.callHarnessMore>[0]["search"]) => client.callHarnessMore({ provider, cursor, search }),
  "harness-read": (provider: Parameters<typeof client.callHarnessRead>[0]["provider"], id: Parameters<typeof client.callHarnessRead>[0]["id"], cursor: Parameters<typeof client.callHarnessRead>[0]["cursor"], finalOnly: Parameters<typeof client.callHarnessRead>[0]["finalOnly"], direction?: Parameters<typeof client.callHarnessRead>[0]["direction"]) => client.callHarnessRead({ provider, id, cursor, finalOnly, direction }),
  "harness-inspect": (provider: Parameters<typeof client.callHarnessInspect>[0]["provider"], id: Parameters<typeof client.callHarnessInspect>[0]["id"], includeMessages?: Parameters<typeof client.callHarnessInspect>[0]["includeMessages"]) => client.callHarnessInspect({ provider, id, includeMessages }),
  "codex-hooks": (action?: Parameters<typeof client.callCodexHooks>[0]["action"], options?: Parameters<typeof client.callCodexHooks>[0]["options"]) => client.callCodexHooks({ action, options }),
  "claude-hooks": (action?: Parameters<typeof client.callClaudeHooks>[0]["action"], options?: Parameters<typeof client.callClaudeHooks>[0]["options"]) => client.callClaudeHooks({ action, options }),
  "antigravity-hooks": (action?: Parameters<typeof client.callAntigravityHooks>[0]["action"], options?: Parameters<typeof client.callAntigravityHooks>[0]["options"]) => client.callAntigravityHooks({ action, options }),
  "harness-change": (provider: Parameters<typeof client.callHarnessChange>[0]["provider"], id: Parameters<typeof client.callHarnessChange>[0]["id"], action: Parameters<typeof client.callHarnessChange>[0]["action"], updatedAt: Parameters<typeof client.callHarnessChange>[0]["updatedAt"]) => client.callHarnessChange({ provider, id, action, updatedAt }),
  "harness-copy-ref": (reference: Parameters<typeof client.callHarnessCopyRef>[0]["reference"]) => client.callHarnessCopyRef({ reference }),
  "harness-open-link": (href: Parameters<typeof client.callHarnessOpenLink>[0]["href"]) => client.callHarnessOpenLink({ href }),
  "note-copy": (text: Parameters<typeof client.callNoteCopy>[0]["text"]) => client.callNoteCopy({ text }),
  "note-copy-image": (session: Parameters<typeof client.callNoteCopyImage>[0]["session"], src: Parameters<typeof client.callNoteCopyImage>[0]["src"], image: Parameters<typeof client.callNoteCopyImage>[0]["image"]) => client.callNoteCopyImage({ session, src, image }),
  "locate": (provider: Parameters<typeof client.callLocate>[0]["provider"], id: Parameters<typeof client.callLocate>[0]["id"]) => client.callLocate({ provider, id }),
  "session.associations": () => client.callSessionAssociations(),
  "session.check": (provider: Parameters<typeof client.callSessionCheck>[0]["provider"], id: Parameters<typeof client.callSessionCheck>[0]["id"], updatedAt: Parameters<typeof client.callSessionCheck>[0]["updatedAt"]) => client.callSessionCheck({ provider, id, updatedAt }),
  "session.signals": (since?: Parameters<typeof client.callSessionSignals>[0]["since"]) => client.callSessionSignals({ since }),
  "session.alerts": (since: Parameters<typeof client.callSessionAlerts>[0]["since"]) => client.callSessionAlerts({ since }),
  "session.context": (action: Parameters<typeof client.callSessionContext>[0]["action"], data?: Parameters<typeof client.callSessionContext>[0]["data"]) => client.callSessionContext({ action, data }),
  "pet-selection": (selection: Parameters<typeof client.callPetSelection>[0]["selection"]) => client.callPetSelection({ selection }),
  "notebook": (action: Parameters<typeof client.callNotebook>[0]["action"], session: Parameters<typeof client.callNotebook>[0]["session"], payload: Parameters<typeof client.callNotebook>[0]["payload"]) => client.callNotebook({ action, session, payload }),
  "note-connect": (action: Parameters<typeof client.callNoteConnect>[0]["action"], session: Parameters<typeof client.callNoteConnect>[0]["session"], payload: Parameters<typeof client.callNoteConnect>[0]["payload"]) => client.callNoteConnect({ action, session, payload }),
  "session.reminder": (provider: Parameters<typeof client.callSessionReminder>[0]["provider"], id: Parameters<typeof client.callSessionReminder>[0]["id"]) => client.callSessionReminder({ provider, id }),
  "session.announced": (provider: Parameters<typeof client.callSessionAnnounced>[0]["provider"], id: Parameters<typeof client.callSessionAnnounced>[0]["id"], revision: Parameters<typeof client.callSessionAnnounced>[0]["revision"]) => client.callSessionAnnounced({ provider, id, revision }),
  "open-project": (path: Parameters<typeof client.callOpenProject>[0]["path"], target: Parameters<typeof client.callOpenProject>[0]["target"]) => client.callOpenProject({ path, target }),
  "note-history": (action: Parameters<typeof client.callNoteHistory>[0]["action"], session: Parameters<typeof client.callNoteHistory>[0]["session"], payload: Parameters<typeof client.callNoteHistory>[0]["payload"]) => client.callNoteHistory({ action, session, payload }),
  "auto-hide": (patch?: Parameters<typeof client.callAutoHide>[0]["patch"]) => client.callAutoHide({ patch }),
  "log-level": (level?: Parameters<typeof client.callLogLevel>[0]["level"]) => client.callLogLevel({ level }),
  "diagnostics": () => client.callDiagnostics()
} as const

export type Method = keyof typeof operations
export type Args<M extends Method> = Parameters<(typeof operations)[M]>
export type Result<M extends Method> = Awaited<ReturnType<(typeof operations)[M]>>
export function invoke<M extends Method>(method: M, ...args: Args<M>): Promise<Result<M>> {
  if (!Object.hasOwn(operations, method)) throw Error('Invalid plugin method')
  const call = operations[method] as (...args: Args<M>) => Promise<Result<M>>
  return call(...args)
}
