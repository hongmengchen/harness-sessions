// Optional Codex command hook. Standalone, no SDK, no network, no output.
const fs = require('node:fs/promises')
const path = require('node:path')
const { homedir } = require('node:os')
const { randomUUID } = require('node:crypto')
const folder = path.basename(__filename).startsWith('codex-v2-hook-') ? path.resolve(__dirname,'..','codex-events')
  : path.join(process.env.LOCALAPPDATA || process.env.XDG_CACHE_HOME || path.join(homedir(), '.cache'),
  'hmck', 'harness-sessions', 'codex-events')
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i
const states = new Map([
  ['UserPromptSubmit', 'working'], ['PreToolUse', 'working'], ['PermissionRequest', 'waiting'],
  ['PostToolUse', 'working'], ['Stop', 'done'], ['Interrupt', 'stopped']
])
const events = [...states.keys()]
const active = live => live === 'working' || live === 'waiting'
const ttl = 15 * 60 * 1000

async function read(id, dir) {
  if (typeof id !== 'string' || !uuid.test(id)) return
  try {
    const data = JSON.parse(await fs.readFile(path.join(dir, id + '.json'), 'utf8'))
    const age = Date.now() - data.at
    if (Number.isFinite(data.at) && age >= 0 && age < ttl &&
        (active(data.live) || ['done', 'stopped'].includes(data.live))) return data
  } catch { /* no valid signal */ }
}

async function record(event, dir = folder) {
  const { session_id: id, hook_event_name: name, turn_id: turn } = event
  if (typeof id !== 'string' || !uuid.test(id) || event.agent_id || !states.has(name)) return
  const turnId = typeof turn === 'string' && uuid.test(turn) ? turn : null
  const at = Date.now()
  const question = name === 'PreToolUse' && event.tool_name === 'request_user_input'
  const live = question ? 'waiting' : states.get(name)
  await fs.mkdir(dir, {recursive:true, mode:0o700})
  const file = path.join(dir, id + '.json')
  // Parallel tool completions must not race a terminal event for the same turn.
  const lock = file + '.lock'
  for (let i = 0; ; i++) {
    try { await fs.mkdir(lock); break } catch (e) {
      if (e.code !== 'EEXIST' || i >= 20) return
      if (i === 0 && at - (await fs.stat(lock).catch(() => null))?.mtimeMs > 5000) await fs.rmdir(lock).catch(() => {})
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  }
  const tmp = path.join(dir, randomUUID() + '.tmp')
  try {
    const last = await read(id, dir)
    if (last && name !== 'UserPromptSubmit') {
      if (last.turnId && turnId && last.turnId !== turnId) return
      if (!active(last.live) && active(live)) return
      if (last.question && active(live) && event.tool_name !== 'request_user_input') return
      if (last.live === 'waiting' && name === 'PreToolUse' && !question) return
      if (last.at > at && active(live)) return
    }
    if (name === 'UserPromptSubmit' && last?.turnId && turnId === last.turnId) return
    const next = {live, ...(question && {question:true}), turnId: turnId || (name !== 'UserPromptSubmit' && last?.turnId) || null, at}
    await fs.writeFile(tmp, JSON.stringify(next), {flag:'wx', mode:0o600})
    await fs.rename(tmp, file)
  } finally {
    await fs.unlink(tmp).catch(() => {})
    await fs.rmdir(lock).catch(() => {})
  }
}

async function recentEvent(id, dir = folder) {
  const data = await read(id, dir)
  if (data) return {live:data.live, at:data.at}
}

async function recentEvents(dir = folder) {
  const files = await fs.readdir(dir).catch(() => [])
  const result = new Map()
  await Promise.all(files.filter(f => f.endsWith('.json')).map(async file => {
    const id = file.slice(0,-5)
    const signal = await recentEvent(id, dir)
    if (signal) result.set(id, signal)
  }))
  return result
}

async function main() {
  process.stdin.setEncoding('utf8')
  let data = ''
  let oversized = false
  for await (const chunk of process.stdin) {
    if (data.length + chunk.length > 1024 * 1024) oversized = true
    if (!oversized) data += chunk
  }
  if (!oversized) await record(JSON.parse(data))
}

if (require.main === module) main().catch(() => {})
module.exports = { events, active, record, recentEvent, recentEvents }
