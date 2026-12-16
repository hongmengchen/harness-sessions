// Optional Codex command hook. Standalone, no SDK, no network, no output.
const fs = require('node:fs/promises')
const path = require('node:path')
const { homedir } = require('node:os')
const { randomUUID } = require('node:crypto')
const folder = path.join(process.env.LOCALAPPDATA || process.env.XDG_CACHE_HOME || path.join(homedir(), '.cache'),
  'hmck', 'harness-sessions', 'codex-events')
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i
const states = new Map([['UserPromptSubmit', 'working'], ['Stop', 'done'], ['Interrupt', 'stopped']])

async function record(event, dir = folder) {
  const { session_id: id, hook_event_name: name, turn_id: turn } = event
  if (!uuid.test(id) || typeof id !== 'string' || event.agent_id) return
  const live = states.get(name)
  if (!live) return
  const file = path.join(dir, id + '.json')
  const turnId = typeof turn === 'string' && uuid.test(turn) ? turn : null
  if (live !== 'working' && turnId) {
    const last = await fs.readFile(file, 'utf8').then(JSON.parse).catch(() => null)
    if (last?.turnId && last.turnId !== turnId && last.live === 'working') return
  }
  await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  const tmp = path.join(dir, randomUUID() + '.tmp')
  try {
    await fs.writeFile(tmp, JSON.stringify({ live, turnId, at: Date.now() }), { flag: 'wx', mode: 0o600 })
    await fs.rename(tmp, file)
  } finally { await fs.unlink(tmp).catch(() => {}) }
}

async function recentEvents(dir = folder) {
  const files = await fs.readdir(dir).catch(() => [])
  const events = new Map()
  await Promise.all(files.filter(f => f.endsWith('.json') && uuid.test(f.slice(0,-5))).map(async file => {
    try {
      const { live, at } = JSON.parse(await fs.readFile(path.join(dir,file), 'utf8'))
      const age = Date.now() - at
      if (age >= 0 && age < 15 * 60 * 1000 && ['working','done','stopped'].includes(live)) {
        events.set(file.slice(0,-5), { live, at })
      }
    } catch { /* optional, never block history */ }
  }))
  return events
}

async function main() {
  process.stdin.setEncoding('utf8')
  let data = ''
  for await (const chunk of process.stdin) {
    if (data.length + chunk.length > 1024 * 1024) return
    data += chunk
  }
  await record(JSON.parse(data))
}

if (require.main === module) main().catch(() => {})
module.exports = { record, recentEvents }
