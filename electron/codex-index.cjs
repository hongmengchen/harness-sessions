const path = require('node:path')
const { homedir } = require('node:os')
const { readFile, stat } = require('node:fs/promises')
const { recentEvents } = require('./codex-hook.cjs')
const { directoryKey } = require('./harness-projects.cjs')

// Paginated Codex threads may not have rollout files. Only read metadata.
// If the internal schema changes, fall back to the App Server.
function snapshot(home, scope) {
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(path.join(home, 'state_5.sqlite'), { readOnly: true })
  try {
    db.exec('PRAGMA query_only=ON; BEGIN')
    const projects = db.prepare('SELECT id, name FROM projects ORDER BY position').all()
    const roots = db.prepare('SELECT project_id, path FROM project_roots ORDER BY position').all()
    const byProject = Map.groupBy(roots, root => root.project_id)
    for (const project of projects) project.roots = byProject.get(project.id) ?? []
    const columns = new Set(db.prepare('PRAGMA table_info(threads)').all().map(row=>row.name))
    const hasSections = columns.has('thread_section_id') && columns.has('section_position') &&
      db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='thread_sections'").get()
    const sections = hasSections ? db.prepare('SELECT id,name FROM thread_sections').all() : []
    const section = hasSections ? 'thread_section_id AS sectionId, section_position AS sectionPosition,' : ''
    const pinned = columns.has('is_pinned') ? 'is_pinned AS pinned,' : ''
    const created = columns.has('created_at_ms') ? 'created_at_ms' : 'NULL'
    const attached = columns.has('attached_thread_parent_id') ? 'attached_thread_parent_id' : 'NULL'
    const select = archived => db.prepare(`SELECT id, cwd, git_branch, project_id AS projectId, ${created} AS createdMs,
      ${section} ${pinned} ${attached} AS attachedToThreadId, name, substr(title,1,240) AS preview, coalesce(recency_at_ms,updated_at*1000) AS stamp
      FROM threads WHERE ${archived ? 'archived=1 AND attached_thread_parent_id IS NOT NULL' : 'archived=0'}
      AND source IN ('cli','vscode','exec','appServer','app_server','unknown') ORDER BY stamp DESC,id`).all()
    const threads = scope === 'archived' ? [] : select(false)
    const archivedAttached = scope !== 'active' && columns.has('attached_thread_parent_id') ? select(true) : []
    return { projects, threads, archivedAttached, sections }
  } finally {
    db.close()
  }
}

// Resolve only Codex-managed worktrees, never guess from the repository name.
function worktreePointer(home, prefix, cwd) {
  const key = directoryKey(cwd)
  if (!key.startsWith(prefix)) return
  const [slot, repo] = key.slice(prefix.length).split('/')
  if (!slot || !repo || [slot, repo].some(s => s === '.' || s === '..' || s.includes(':'))) return
  return path.join(home, 'worktrees', slot, repo, '.git')
}

async function mainRoot(pointer) {
  try {
    const info = await stat(pointer)
    if (!info.isFile() || info.size > 4096) return
    const match = /^gitdir: (.+)[\\/]\.git[\\/]worktrees[\\/][^\\/\r\n]+\s*$/.exec(await readFile(pointer, 'utf8'))
    if (match) return path.resolve(path.dirname(pointer), match[1])
  } catch { /* removed worktree */ }
}

async function readIndex(home = path.resolve(process.env.CODEX_HOME || path.join(homedir(), '.codex')), eventsDir, scope = 'all') {
  const { projects, threads, archivedAttached, sections } = snapshot(home, scope)
  if (scope !== 'archived' && !threads.length && !projects.length) throw Error('Codex index unavailable')
  const events = await recentEvents(eventsDir)
  const prefix = directoryKey(path.join(home, 'worktrees')) + '/'
  const pointers = new Map()
  const roots = new Map()
  const groups = [threads, archivedAttached]
  for (const rows of groups) for (const t of rows) {
    t.updatedAt = t.stamp / 1000
    t.hook = events.get(t.id)
    if (t.git_branch) t.gitInfo = { branch: t.git_branch }
    if (pointers.has(t.cwd)) continue
    const pointer = worktreePointer(home, prefix, t.cwd)
    pointers.set(t.cwd, pointer)
    if (pointer) roots.set(pointer, undefined)
  }
  // A large catalog may have thousands of threads sharing a handful of worktrees.
  // Bound filesystem concurrency and avoid allocating a promise for each thread.
  const pending = roots.keys()
  async function resolveRoots() {
    for (const pointer of pending) roots.set(pointer, await mainRoot(pointer))
  }
  if (roots.size) {
    await Promise.all(Array.from({ length: Math.min(8, roots.size) }, resolveRoots))
    for (const rows of groups) for (const t of rows) t.mainRoot = roots.get(pointers.get(t.cwd))
  }
  return { projects, threads, archivedAttached, sections, indexed: true, cursor: { active: false, archived: null } }
}

// Codex Stop does not distinguish a failed turn. Query only terminal status
// metadata, never error_json, item_json or chat bodies. Older builds use hooks.
function turnSignals(since,home=process.env.CODEX_HOME || path.join(homedir(),'.codex')){
  if(!Number.isSafeInteger(since))return []
  const now=Date.now()
  let history,state
  try{
    const {DatabaseSync}=require('node:sqlite')
    history=new DatabaseSync(path.join(home,'thread_history_1.sqlite'),{readOnly:true})
    history.exec('PRAGMA query_only=ON')
    const rows=history.prepare(`SELECT t.thread_id id,t.turn_id turnId,t.completed_at*1000 at,t.status
      FROM thread_turns t WHERE t.completed_at>=? AND t.completed_at<=?
      AND t.status IN ('failed','completed','interrupted')
      AND NOT EXISTS (SELECT 1 FROM thread_turns n WHERE n.thread_id=t.thread_id
        AND n.rollout_ordinal>t.rollout_ordinal)
      ORDER BY t.completed_at DESC LIMIT 60`).all(Math.ceil(Math.max(since,now-900000)/1000),Math.floor(now/1000))
    if(!rows.length)return []
    state=new DatabaseSync(path.join(home,'state_5.sqlite'),{readOnly:true})
    state.exec('PRAGMA query_only=ON')
    const visible=state.prepare(`SELECT 1 FROM threads WHERE id=? AND archived=0 AND attached_thread_parent_id IS NULL
      AND source IN ('cli','vscode','exec','appServer','app_server','unknown')`)
    return rows.filter(r=>visible.get(r.id)).map(({id,turnId,at,status})=>({
      id,turnId,at,live:{failed:'failed',completed:'done',interrupted:'stopped'}[status]
    }))
  }catch{return []}
  finally{history?.close();state?.close()}
}

module.exports = { readIndex,turnSignals }
