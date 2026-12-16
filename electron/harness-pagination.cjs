const recentLimit = 24

async function collectSessions(load, cursor, match) {
  const sessions = []
  const limit = match ? 60 : recentLimit
  const pages = match ? 4 : 1
  const seen = new Set()
  for (let page = 0; page < pages; page++) {
    seen.add(cursor)
    const batch = await load(cursor, limit)
    sessions.push(...(match ? batch.sessions.filter(match) : batch.sessions))
    cursor = batch.cursor ?? null
    if (cursor === null) break
    if (seen.has(cursor)) throw new Error('Harness 返回了重复的会话游标。')
    if (sessions.length >= recentLimit) break
  }
  return { sessions, cursor }
}

// Cursor is the exclusive byte boundary of the unread prefix. Appending to the log
// between requests cannot move it. Decode only whole UTF-8 lines, including CRLF.
async function readJsonTail(file, cursor, convert, limit = 40) {
  const handle = await require('node:fs/promises').open(file, 'r')
  const messages = []
  const fragments = []
  let length = 0
  function consume(part) {
    length += part.length
    if (length > 16 * 1024 * 1024) throw Error('单条消息超过读取上限。')
    if (!length) return
    const line = fragments.length ? Buffer.concat([part, ...fragments.reverse()], length) : part
    fragments.length = length = 0
    let row
    try { row = JSON.parse(line.toString('utf8')) } catch { return }
    if (!row || typeof row !== 'object') return
    const entry = convert(row)
    if (Array.isArray(entry)) messages.unshift(...entry)
    else if (entry) messages.unshift(entry)
  }
  try {
    const info = await handle.stat()
    let pos = cursor ?? info.size
    if (!info.isFile() || !Number.isSafeInteger(pos) || pos < 0 || pos > info.size) throw Error('会话文件已变化，请刷新。')
    const end = pos
    while (pos > 0) {
      const size = Math.min(65536, pos)
      pos -= size
      const chunk = Buffer.allocUnsafe(size)
      const { bytesRead } = await handle.read(chunk, 0, size, pos)
      if (bytesRead !== size) throw Error('会话文件已变化，请刷新。')
      let stop = size
      for (let i = size - 1; i >= 0; i--) {
        if (chunk[i] !== 10) continue
        consume(chunk.subarray(i + 1, stop))
        stop = i
        const boundary = pos + i + 1
        if (messages.length >= limit || end - boundary >= 4 * 1024 * 1024) return { messages, cursor: boundary }
      }
      // Save partial lines as slices. Concatenating each 64 KiB chunk repeatedly
      // would make reading a long tool result quadratic.
      if (stop) fragments.push(chunk.subarray(0, stop))
      length += stop
      if (length > 16 * 1024 * 1024) throw Error('单条消息超过读取上限。')
    }
    consume(Buffer.alloc(0))
    return { messages, cursor: null }
  } finally { await handle.close() }
}

module.exports = { collectSessions, recentLimit, readJsonTail }
