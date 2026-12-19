const { createInterface } = require('node:readline')
const { lstat, realpath, open } = require('node:fs/promises')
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

const path = require('node:path')
const { createHash } = require('node:crypto')
const { pipeline } = require('node:stream/promises')
const { createZstdDecompress } = require('node:zlib')

function blocked(message) {
  return Object.assign(Error(message), {code:'CODEX_VALIDATION'})
}
const changed = () => blocked('确认期间会话已变化，请刷新后重新审查。')
const stamp = info => [info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].join(':')

// App Server may report the logical .jsonl path even for compressed rollouts.
async function locate(thread,id,archived) {
  const home = path.resolve(process.env.CODEX_HOME || path.join(require('node:os').homedir(), '.codex'))
  const file = thread?.path
  const folder = archived ? 'archived_sessions' : 'sessions'
  const canonical = await realpath(home)
  const invalid = () => blocked('无法核实 Codex 会话身份或归档位置，请刷新列表。')
  if (!file || !path.isAbsolute(file) || thread.id!==id || !/^[a-f0-9-]{36}$/i.test(id)) throw invalid()
  const raw = file.replace(/\.zst$/, '')
  const rel = [home,canonical].map(base=>path.relative(path.join(base,folder),raw))
    .find(r=>r&&!r.startsWith('..')&&!path.isAbsolute(r))
  if (!raw.endsWith('-'+id+'.jsonl') || !rel) throw invalid()
  const [plain,zst] = await Promise.all([raw,raw+'.zst'].map(name =>
    lstat(name,{bigint:true}).catch(e=>{ if(e.code!=='ENOENT')throw e })))
  if (plain && zst) throw blocked('同一会话有普通和压缩两份日志，无法确认操作对象，请在 Codex 中核对。')
  const info = plain || zst
  if (!info) throw blocked('未找到 Codex 会话日志，请刷新列表并核对归档状态。')
  if (!info.isFile() || info.nlink!==1n) throw invalid()
  const name = plain ? raw : raw+'.zst'
  const expected = path.join(canonical,folder,rel+(plain?'':'.zst'))
  const actual = await realpath(name)
  if (path.relative(expected,actual)) throw invalid()
  return {name:actual,stamp:stamp(info),compressed:!!zst}
}

// Node can return decoded bytes even if the final block or checksum is cut
// short. Check framing independently, leaving content/checksum validation to zlib.
async function* completeFrames(chunks) {
  let part='header', need=5, buf=Buffer.alloc(0), checksum=false, last=false
  for await (const chunk of chunks) {
    let rest=chunk
    while (rest.length) {
      const n=Math.min(need,rest.length)
      if (part==='header'||part==='block') buf=Buffer.concat([buf,rest.subarray(0,n)])
      rest=rest.subarray(n)
      need-=n
      if (need) continue
      if (part==='header') {
        if(buf.readUInt32LE()!==0xfd2fb528)throw Error('frame')
        const flags=buf[4],single=!!(flags&32)
        checksum=!!(flags&4)
        part='fields'
        need=(single?0:1)+[0,1,2,4][flags&3]+[single?1:0,2,4,8][flags>>6]
      } else if(part==='block') {
        const block=buf.readUIntLE(0,3)
        last=!!(block&1)
        part='payload'
        need=((block>>1)&3)===1?1:block>>>3
      }
      buf=Buffer.alloc(0)
      if(!need && part==='payload' && last && checksum){part='checksum';need=4;checksum=false}
      if(!need){
        part=(part==='checksum'||(part==='payload'&&last))?'header':'block'
        need=part==='header'?5:3
      }
    }
    yield chunk
  }
  if(part!=='header'||need!==5)throw Error('truncated')
}

async function resolveRollout(thread,id,archived,verify=true) {
  try {
    const log = await locate(thread,id,archived)
    const hash = createHash('sha256')
    hash.update(JSON.stringify([log.name,log.stamp,thread.cwd,thread.name,thread.updatedAt]))
    if (!verify) return hash.digest('hex')
    const handle = await open(log.name,'r')
    try {
      if (stamp(await handle.stat({bigint:true}))!==log.stamp) throw changed()
      const decoder = new TextDecoder('utf-8',{fatal:true})
      let pending='', first=true, identityError
      const line = text=>{
        if (!text.trim()) return
        const entry=JSON.parse(text)
        if (!entry || typeof entry.type!=='string') throw blocked('会话日志格式异常，已停止操作。')
        if (first && (entry.type!=='session_meta'||entry.payload?.id!==id))
          identityError=blocked('Codex 日志身份不匹配，已停止操作。')
        first=false
      }
      await pipeline(handle.createReadStream({autoClose:false}),
        ...(log.compressed?[completeFrames,createZstdDecompress()]:[]), async chunks=>{
          for await (const chunk of chunks) {
            hash.update(chunk)
            const lines=decoder.decode(chunk,{stream:true}).split('\n')
            lines[0]=pending+lines[0]
            pending=lines.pop()
            if(pending.length>128*1024*1024)throw blocked('单条会话记录过大，无法安全复核。')
            for(const text of lines)line(text)
          }
          line(pending+decoder.decode())
        })
      if (identityError) throw identityError
      if (first) throw blocked('Codex 会话日志为空，已停止操作。')
    } finally { await handle.close() }
    const after=await locate(thread,id,archived)
    if (after.name!==log.name||after.stamp!==log.stamp) throw changed()
    return hash.digest('hex')
  } catch(e) {
    if (e.code==='CODEX_VALIDATION') throw e
    throw blocked('Codex 日志损坏、不可读或压缩格式不受支持，已停止操作。请在 Codex 中核对。')
  }
}

async function codexAction(file, threadId, action, expected, archived, eventsDir) {
  return withAppServer(file, async call => {
    const { thread } = await call('thread/read', { threadId, includeTurns: false })
    const snapshot = await resolveRollout(thread,threadId,archived,false)
    const revision = await resolveRollout(thread,threadId,archived)
    if (action!=='check' && expected!==revision) throw changed()
    const { data } = await call('thread/turns/list', { threadId, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' })
    if (!['idle','notLoaded'].includes(thread.status?.type) || data[0]?.status === 'inProgress')
      throw blocked('会话可能仍在运行，请先在 Codex 中结束任务。')
    if (action === 'check') return revision
    if (!(archived ? ['unarchive','delete'] : ['archive']).includes(action)) throw blocked('不支持的操作。')
    const { active, recentEvent } = require('./codex-hook.cjs')
    if (active((await recentEvent(threadId,eventsDir))?.live)) throw blocked('会话已恢复活动。')
    if (snapshot!==await resolveRollout(thread,threadId,archived,false)) throw changed()
    await call('thread/' + action, { threadId })
  })
}

function readCodexState(file, threadId) {
  return withAppServer(file, async call => {
    const [{ thread }, latest] = await Promise.all([
      call('thread/read', { threadId, includeTurns: false }),
      call('thread/turns/list', { threadId, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' }).catch(() => null)
    ])
    const archived=thread.path?.split(path.sep).includes('archived_sessions')
    const transcript = await resolveRollout(thread,threadId,archived,false).catch(()=>null)
    return {
      cwd: thread.cwd,
      recordedBranch: thread.gitInfo?.branch,
      status: thread.status,
      turn: latest?.data?.[0]?.status,
      revision: transcript || String(thread.updatedAt)
    }
  })
}

module.exports = { resolveRollout, withAppServer, codexAction, listCodexArchived, listCodexHistory, listCodexMore, listCodexRecent, readCodexItems, readCodexTurns, readCodexState }
