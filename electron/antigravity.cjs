const path = require('node:path')
const { homedir } = require('node:os')
const { fileURLToPath } = require('node:url')
const { createReadStream } = require('node:fs')
const { readdir, stat } = require('node:fs/promises')

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i

function workspace(value) {
  try {
    const [uri] = JSON.parse(value)
    const url = new URL(uri)
    if (url.protocol !== 'file:' || url.host) return ''
    url.pathname = url.pathname.replace(/^\/([a-z])%3a/i, '/$1:')
    return fileURLToPath(url)
  } catch { return '' }
}

function summaries(root) {
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(path.join(root, 'conversation_summaries.db'), { readOnly: true })
  try {
    return db.prepare(`SELECT conversation_id AS id, title, substr(preview,1,160) AS preview,
      workspace_uris, last_modified_time, nesting_depth, step_count
      FROM conversation_summaries`).all()
  } finally { db.close() }
}

async function transcript(root, id) {
  const logs = path.join(root, 'brain', id, '.system_generated', 'logs')
  for (const name of ['transcript_full.jsonl', 'transcript.jsonl']) {
    const file = path.join(logs, name)
    const info = await stat(file).catch(() => null)
    if (info?.isFile() && info.size) return { file, info }
  }
}

function message(row, finalOnly) {
  let text = typeof row.content === 'string' ? row.content : ''
  const blocks = []
  if (row.type === 'USER_INPUT') {
    text = (text.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/)?.[1] ?? text).trim()
    if (text) return { role: 'user', blocks: [{ text }] }
  } else if (row.type === 'PLANNER_RESPONSE') {
    if (text && !(finalOnly && row.tool_calls?.length)) blocks.push({ text })
    if (!finalOnly && Array.isArray(row.tool_calls)) {
      for (const call of row.tool_calls) blocks.push({ label: String(call.name || '工具'), text: JSON.stringify(call.args ?? {}, null, 2) })
    }
    if (blocks.length) return { role: text ? 'assistant' : 'activity', blocks }
  } else if (!finalOnly && text && ['GENERIC','ERROR_MESSAGE','CHECKPOINT'].includes(row.type)) {
    return { role: 'activity', blocks: [{ label: row.type === 'GENERIC' ? '工具结果' : row.type, text }] }
  }
}

// Byte cursors avoid reparsing earlier pages. Keep CRLF and UTF-8 offsets exact.
async function readPage(file, cursor = 0, finalOnly = false, limit = 40) {
  const messages = []
  let offset = cursor || 0
  const input = createReadStream(file, { start: offset })
  let pending = Buffer.alloc(0)
  function consume(bytes) {
    let row
    try { row = JSON.parse(bytes.toString('utf8')) } catch { return }
    const result = message(row, finalOnly)
    if (result) messages.push(result)
  }
  try {
    for await (const chunk of input) {
      const data = pending.length ? Buffer.concat([pending, chunk]) : chunk
      let start = 0
      for (let end; (end = data.indexOf(10, start)) !== -1;) {
        consume(data.subarray(start, end))
        offset += end - start + 1
        start = end + 1
        if (messages.length >= limit || offset - (cursor || 0) >= 4 * 1024 * 1024) {
          return { messages, cursor: offset < (await stat(file)).size ? offset : null }
        }
      }
      pending = data.subarray(start)
      if (pending.length > 16 * 1024 * 1024) throw Error('Antigravity 单条记录过大。')
    }
    if (pending.length) consume(pending)
    return { messages, cursor: null }
  } finally { input.destroy() }
}

function createAntigravity(base = path.join(homedir(), '.gemini')) {
  let records = new Map()
  async function list() {
    const next = new Map()
    let available = false
    for (const folder of ['antigravity','antigravity-cli','antigravity-insiders']) {
      const root = path.join(base, folder)
      const ids = await readdir(path.join(root, 'brain')).catch(() => [])
      let rows = []
      try { rows = summaries(root); available = true } catch { /* older builds only have logs */ }
      const known = new Set(rows.map(row => row.id))
      for (const id of ids) if (!known.has(id)) rows.push({ id })
      for (const row of rows) {
        const { id } = row
        if (!uuid.test(id) || row.nesting_depth > 0) continue
        const log = await transcript(root, id)
        if (!log && (!row.step_count || next.has(id))) continue
        if (next.get(id)?.file) continue
        let title = row.title?.trim() || row.preview?.trim()
        if (!title && log) {
          const page = await readPage(log.file, 0, true, 1).catch(() => null)
          title = page?.messages[0]?.blocks[0]?.text
        }
        const session = {
          id, title: title?.replace(/\s+/g,' ').slice(0,160) || '未命名会话',
          workspace: workspace(row.workspace_uris),
          updatedAt: Date.parse(row.last_modified_time?.replace(' ', 'T')) || log?.info.mtimeMs || 0,
          summaryOnly: !log, canResume: folder === 'antigravity-cli'
        }
        next.set(id, { session, file: log?.file })
      }
    }
    records = next
    return { available: available || !!next.size, sessions: [...next.values()].map(r => r.session) }
  }
  async function read(id, cursor, finalOnly) {
    const file = records.get(id)?.file
    if (!file) throw Error('Antigravity 只提供了摘要，未找到本地可读的对话记录。')
    return readPage(file, cursor, finalOnly)
  }
  async function revision(id) {
    const file = records.get(id)?.file
    const info = file && await stat(file).catch(() => null)
    return info ? info.size + ':' + info.mtimeMs : null
  }
  return { list, read, revision }
}

module.exports = { createAntigravity, readPage }
