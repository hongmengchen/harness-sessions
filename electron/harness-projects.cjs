const { readFile } = require('node:fs/promises')
const { homedir } = require('node:os')
const path = require('node:path')

function directoryKey(directory) {
  if (typeof directory !== 'string' || !directory) return ''
  if (/^([a-z]:[\\/]|\\\\)/i.test(directory)) {
    directory = directory.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '').replaceAll('\\', '/').toLowerCase()
  }
  return directory.replace(/\/+$/, '') || '/'
}

async function readDesktopProjects() {
  const home = path.resolve(process.env.CODEX_HOME || path.join(homedir(), '.codex'))
  try {
    const state = JSON.parse(await readFile(path.join(home, '.codex-global-state.json'), 'utf8'))
    const maps = state['app-server-project-id-by-legacy-project-id-by-host'] || {}
    const mapping = Object.entries(maps).find(([host]) => host.startsWith('local:') && directoryKey(host.slice(6)) === directoryKey(home))?.[1]
    return {
      projects: state['local-projects'], order: state['project-order'], mapping,
      assignments: state['thread-project-assignments'], projectless: state['projectless-thread-ids']
    }
  } catch {
    return {}
  }
}

function createProjectIndex(native = [], desktop = {}) {
  const projects = new Map()
  const aliases = new Map()
  const add = (id, name, roots) => {
    if (typeof name !== 'string' || !name.trim()) return
    const paths = (Array.isArray(roots) ? roots : []).filter(root => typeof root === 'string' && root.length > 0)
    projects.set(id, { id, name: name.trim(), roots: paths })
  }
  for (const project of native) add(`codex:${project.id}`, project.name, project.roots?.map(root => root.path))
  const legacy = desktop.projects || {}
  const order = Array.isArray(desktop.order) ? desktop.order : []
  const projectless = new Set(Array.isArray(desktop.projectless) ? desktop.projectless : [])
  for (const id of new Set([...order, ...Object.keys(legacy)])) {
    const project = legacy[id]
    if (!project) continue
    const mapped = desktop.mapping?.[id]
    const matching = projects.get(`codex:${mapped}`) || [...projects.values()].find(candidate => (
      candidate.name === project.name && candidate.roots.some(root => Array.isArray(project.rootPaths) && project.rootPaths.some(other => directoryKey(other) === directoryKey(root)))
    ))
    const key = matching?.id || `desktop:${id}`
    if (!matching) add(key, project.name, project.rootPaths)
    if (projects.has(key)) aliases.set(id, key)
  }
  const roots = [...projects].flatMap(([id, project]) => project.roots.map(root => ({ id, root: directoryKey(root) })))
    .sort((a, b) => b.root.length - a.root.length)

  function projectFor(provider, session) {
    if (provider === 'codex') {
      const nativeId = `codex:${session.nativeProject}`
      if (projects.has(nativeId)) return nativeId
      if (projectless.has(session.id)) return 'unassigned'
      const assigned = aliases.get(desktop.assignments?.[session.id]?.projectId)
      if (assigned) return assigned
    }
    const directory = directoryKey(session.mainRoot || session.workspace)
    const matching = roots.find(({ root }) => directory === root || directory.startsWith(root === '/' ? '/' : root + '/'))
    return matching?.id || null
  }

  return { projects: [...projects.values()], projectFor }
}

module.exports = { createProjectIndex, readDesktopProjects, directoryKey }
