const path = require('node:path')
const { homedir } = require('node:os')
const { readFile, stat } = require('node:fs/promises')
const { recentEvents } = require('./codex-hook.cjs')
const { directoryKey } = require('./harness-projects.cjs')

// Paginated Codex threads may not have rollout files. Only read metadata.
// If the internal schema changes, fall back to the App Server.
function snapshot(home) {
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(path.join(home, 'state_5.sqlite'), { readOnly: true })
  try {
    db.exec('PRAGMA query_only=ON; BEGIN')
    const projects = db.prepare('SELECT id, name FROM projects ORDER BY position').all()
    const roots = db.prepare('SELECT project_id, path FROM project_roots ORDER BY position').all()
    for (const project of projects) project.roots = roots.filter(r => r.project_id === project.id)
    const columns = new Set(db.prepare('PRAGMA table_info(threads)').all().map(row=>row.name))
    const hasSections = columns.has('thread_section_id') && columns.has('section_position') &&
      db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='thread_sections'").get()
    const sections = hasSections ? db.prepare('SELECT id,name FROM thread_sections').all() : []
    const section = hasSections ? 'thread_section_id AS sectionId, section_position AS sectionPosition,' : ''
    const pinned = columns.has('is_pinned') ? 'is_pinned AS pinned,' : ''
    const created = columns.has('created_at_ms') ? 'created_at_ms' : 'NULL'
    const threads = db.prepare(`SELECT id, cwd, git_branch, project_id AS projectId, ${created} AS createdMs,
      ${section} ${pinned} name, substr(title,1,240) AS preview, coalesce(recency_at_ms,updated_at*1000) AS stamp
      FROM threads WHERE archived=0 AND source IN ('cli','vscode','exec','appServer','app_server','unknown')
      AND attached_thread_parent_id IS NULL ORDER BY stamp DESC,id`).all()
    return { projects, threads, sections }
  } finally {
    db.close()
  }
}

// Resolve only Codex-managed worktrees, never guess from the repository name.
async function mainRoot(home, cwd) {
  const prefix = directoryKey(path.join(home, 'worktrees')) + '/'
  const key = directoryKey(cwd)
  if (!key.startsWith(prefix)) return
  const [slot, repo] = key.slice(prefix.length).split('/')
  if (!slot || !repo || [slot, repo].some(s => s === '.' || s === '..' || s.includes(':'))) return
  const pointer = path.join(home, 'worktrees', slot, repo, '.git')
  try {
    const info = await stat(pointer)
    if (!info.isFile() || info.size > 4096) return
    const match = /^gitdir: (.+)[\\/]\.git[\\/]worktrees[\\/][^\\/\r\n]+\s*$/.exec(await readFile(pointer, 'utf8'))
    if (match) return path.resolve(path.dirname(pointer), match[1])
  } catch { /* removed worktree */ }
}

async function readIndex(home = path.resolve(process.env.CODEX_HOME || path.join(homedir(), '.codex'))) {
  const { projects, threads, sections } = snapshot(home)
  if (!threads.length && !projects.length) throw Error('Codex index unavailable')
  const events = await recentEvents()
  const roots = new Map()
  for (const t of threads) {
    t.updatedAt = t.stamp / 1000
    t.hook = events.get(t.id)
    if (t.git_branch) t.gitInfo = { branch: t.git_branch }
    if (!roots.has(t.cwd)) roots.set(t.cwd, mainRoot(home, t.cwd))
  }
  await Promise.all(threads.map(async t => { t.mainRoot = await roots.get(t.cwd) }))
  return { projects, threads, sections, indexed: true, cursor: { active: false, archived: null } }
}

module.exports = { readIndex }
