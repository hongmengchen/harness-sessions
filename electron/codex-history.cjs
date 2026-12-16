const { createInterface } = require('node:readline')
const { stat, realpath } = require('node:fs/promises')
const { version } = require('../plugin.json')
const { spawnHarness } = require('./harness-cli.cjs')
const { collectSessions } = require('./harness-pagination.cjs')

const listPageSize = 100
const sourceKinds = ['cli', 'vscode', 'exec', 'appServer', 'unknown']

async function withAppServer(file, operation) {
  const child = spawnHarness(file, 'server', ['pipe', 'pipe', 'ignore'])
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  let id = 0
  let stopped
  const pending = new Map()

  function stop(error) {
    stopped ||= error
    for (const receive of pending.values()) receive(error)
  }
  child.once('error', () => stop(new Error('无法启动 Codex App Server。')))
  child.once('exit', () => stop(new Error('Codex App Server 已退出。')))
  child.stdin.on('error', () => stop(new Error('与 Codex App Server 的连接已关闭。')))
  lines.on('close', () => stop(new Error('Codex App Server 的输出已关闭。')))
  lines.on('line', line => {
    let message
    try { message = JSON.parse(line) } catch { return }
    if (message?.error) {
      const error = new Error('Codex App Server 无法读取此历史记录。')
      pending.get(message.id)?.(error, null, message.error)
    } else if (message && Object.hasOwn(message, 'result')) {
      pending.get(message.id)?.(null, message.result)
    }
  })

  const send = message => child.stdin.write(`${JSON.stringify(message)}\n`)
  function call(method, params) {
    if (stopped) return Promise.reject(stopped)
    const requestId = ++id
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => stop(new Error('Codex App Server 请求超时，请刷新核实结果。')), 30000)
      pending.set(requestId, (error, result, rpcError) => {
        clearTimeout(timeout)
        pending.delete(requestId)
        if (rpcError) error.unsupported = rpcError.code === -32601 ||
          (rpcError.code === -32600 && rpcError.message?.includes('unknown variant `' + method + '`'))
        if (error) reject(error)
        else resolve(result)
      })
      send({ id: requestId, method, params })
    })
  }

  try {
    await call('initialize', {
      clientInfo: { name: 'harness_desk', title: 'Harness Desk', version },
      capabilities: { experimentalApi: true }
    })
    send({ method: 'initialized' })
    return await operation(call)
  } finally {
    child.stdin.end()
    lines.close()
    // Give both the native executable and installations with a shell shim time to exit on EOF.
    const timeout = setTimeout(() => child.kill(), 1000)
    timeout.unref()
    child.once('close', () => clearTimeout(timeout))
  }
}

async function pages(call, method, params) {
  const rows = []
  const cursors = new Set()
  let cursor
  do {
    const page = await call(method, { ...params, cursor, limit: listPageSize })
    rows.push(...page.data)
    cursor = page.nextCursor
    if (cursor && cursors.has(cursor)) throw new Error('Codex 返回了重复的列表游标。')
    cursors.add(cursor)
  } while (cursor)
  return rows
}

function threadPage(call, archived, cursor, match) {
  return collectSessions(async (next, limit) => {
    const page = await call('thread/list', {
      cursor: next, limit, sortKey: 'updated_at', modelProviders: [], sourceKinds, archived
    })
    const sessions = archived ? page.data.map(thread => ({ ...thread, archived: true })) : page.data
    return { sessions, cursor: page.nextCursor }
  }, cursor, match)
}

function listCodexHistory(file) {
  return withAppServer(file, async call => {
    const [projects, recent] = await Promise.all([
      pages(call, 'project/list', {}).catch(() => []),
      pages(call,'thread/list',{sortKey:'updated_at', modelProviders:[], sourceKinds, archived:false})
    ])
    return { projects, threads:recent, cursor:{active:false,archived:null} }
  })
}

function listCodexArchived(file) {
  return withAppServer(file, call => pages(call, 'thread/list', {
    sortKey: 'updated_at', modelProviders: [], sourceKinds, archived: true
  }))
}

function listCodexRecent(file) {
  return withAppServer(file, call => threadPage(call, false, null))
}

function listCodexMore(file, cursor, match) {
  return withAppServer(file, async call => {
    const empty = { sessions: [], cursor: null }
    const [active, archived] = await Promise.all([
      cursor?.active === false ? empty : threadPage(call, false, cursor?.active ?? null, match),
      cursor?.archived === false ? empty : threadPage(call, true, cursor?.archived ?? null, match)
    ])
    const next = { active: active.cursor ?? false, archived: archived.cursor ?? false }
    const sessions = new Map(active.sessions.map(thread => [thread.id, thread]))
    for (const thread of archived.sessions) sessions.set(thread.id, thread)
    return { sessions: [...sessions.values()], cursor: next.active || next.archived ? next : null }
  })
}

function readCodexItems(file, threadId, cursor, limit, latest=false) {
  return withAppServer(file, async call => {
    // Some App Server builds only expose turn pagination. Keep its cursor
    // distinct so the next request never passes it to the item endpoint.
    const viaTurns = latest && typeof cursor === 'string' && cursor.startsWith('turns:')
    if (!viaTurns && typeof cursor !== 'number') {
      try {
        const page = await call('thread/items/list', { threadId, cursor, limit, sortDirection:latest?'desc':'asc' })
        return { items: (latest ? page.data.reverse() : page.data).map(row => row.item), cursor: page.nextCursor }
      } catch (error) {
        if (cursor || !error.unsupported) throw error
      }
    }
    if (latest) {
      const page = await call('thread/turns/list', {
        threadId, cursor: viaTurns ? cursor.slice(6) : null, limit: 3, itemsView: 'full', sortDirection: 'desc'
      })
      return {
        items: page.data.reverse().flatMap(turn => turn.items),
        cursor: page.nextCursor ? 'turns:' + page.nextCursor : null
      }
    }
    // Older App Servers expose history as part of thread/read.
    const { thread } = await call('thread/read', { threadId, includeTurns: true })
    const items = thread.turns.flatMap(turn => turn.items)
    const offset = cursor ?? 0
    const end = offset + limit
    return { items: items.slice(offset, end), cursor: end < items.length ? end : null }
  })
}

function readCodexTurns(file, threadId, cursor, limit, itemsView = 'full', latest=false) {
  return withAppServer(file, async call => {
    if (typeof cursor !== 'number') {
      try {
        const page = await call('thread/turns/list', { threadId, cursor, limit, itemsView, sortDirection: latest?'desc':'asc' })
        return { turns: latest ? page.data.reverse() : page.data, cursor: page.nextCursor }
      } catch (error) {
        if (cursor || !error.unsupported) throw error
      }
    }
    if(latest)throw Error('当前 Codex 暂不支持倒序分页，请更新 Codex。')
    const { thread } = await call('thread/read', { threadId, includeTurns: true })
    const offset = cursor ?? 0
    const end = offset + limit
    return { turns: thread.turns.slice(offset, end), cursor: end < thread.turns.length ? end : null }
  })
}

async function codexAction(file, threadId, action, expected, archived) {
  return withAppServer(file, async call => {
    const { thread } = await call('thread/read', { threadId, includeTurns: false })
    const { data } = await call('thread/turns/list', { threadId, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' })
    if (!['idle','notLoaded'].includes(thread.status?.type) || data[0]?.status === 'inProgress') {
      throw Error('会话可能仍在运行，请先在 Codex 中结束任务。')
    }
    const path = require('node:path')
    const home = path.resolve(process.env.CODEX_HOME || path.join(require('node:os').homedir(), '.codex'))
    const folder = archived ? 'archived_sessions' : 'sessions'
    const relative = thread.path && path.relative(await realpath(path.join(home, folder)), await realpath(thread.path))
    if (thread.id !== threadId || !relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw Error('无法核实 Codex 会话或归档位置，请刷新列表。')
    }
    const info = await stat(thread.path)
    if (!info.isFile()) throw Error('无法核实会话文件。')
    const revision = JSON.stringify([thread.path, thread.cwd, thread.name, thread.updatedAt, info.size, info.mtimeMs])
    if (action === 'check') return revision
    if (expected !== revision) throw Error('确认期间会话已变化，请刷新后重试。')
    if (!(archived ? ['unarchive','delete'] : ['archive']).includes(action)) throw Error('不支持的操作。')
    const { active, recentEvent } = require('./codex-hook.cjs')
    if (active((await recentEvent(threadId))?.live)) throw Error('会话已恢复活动。')
    await call('thread/' + action, { threadId })
  })
}

function readCodexState(file, threadId) {
  return withAppServer(file, async call => {
    const [{ thread }, latest] = await Promise.all([
      call('thread/read', { threadId, includeTurns: false }),
      call('thread/turns/list', { threadId, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' }).catch(() => null)
    ])
    const transcript = thread.path ? await stat(thread.path).catch(() => null) : null
    return {
      cwd: thread.cwd,
      recordedBranch: thread.gitInfo?.branch,
      status: thread.status,
      turn: latest?.data?.[0]?.status,
      revision: transcript ? `${transcript.size}:${transcript.mtimeMs}` : String(thread.updatedAt)
    }
  })
}

module.exports = { withAppServer, codexAction, listCodexArchived, listCodexHistory, listCodexMore, listCodexRecent, readCodexItems, readCodexTurns, readCodexState }
