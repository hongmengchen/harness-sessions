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

module.exports = { collectSessions, recentLimit }
