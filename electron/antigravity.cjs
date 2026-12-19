const path = require('node:path')
const { homedir } = require('node:os')
const { fileURLToPath } = require('node:url')
const { createReadStream } = require('node:fs')
const { directoryProjects, orderProjects, ranks } = require('./harness-projects.cjs')
const { readJsonTail } = require('./harness-pagination.cjs')
const { readdir, stat, readFile } = require('node:fs/promises')

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i

function workspace(uri) {
  try {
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
    const columns = db.prepare('pragma table_info(conversation_summaries)').all()
    const project = columns.some(c=>c.name==='project_id') ? 'project_id' : 'NULL'
    return db.prepare(`SELECT ${project} AS projectId, conversation_id AS id, title, substr(preview,1,160) AS preview,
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
  // Keep slices until the line ends. Copying a growing prefix on every chunk
  // makes a single multi-MiB tool record quadratic.
  const fragments = []
  let length = 0
  function append(part) {
    if (!part.length) return
    length += part.length
    if (length > 16 * 1024 * 1024) throw Error('Antigravity 单条记录过大。')
    fragments.push(part)
  }
  function consume() {
    if (!length) return
    const bytes = fragments.length === 1 ? fragments[0] : Buffer.concat(fragments, length)
    fragments.length = length = 0
    let row
    try { row = JSON.parse(bytes.toString('utf8')) } catch { return }
    if (!row || typeof row !== 'object') return
    const result = message(row, finalOnly)
    if (result) messages.push(result)
  }
  try {
    for await (const chunk of input) {
      let start = 0
      for (let end; (end = chunk.indexOf(10, start)) !== -1;) {
        append(chunk.subarray(start, end))
        offset += length + 1
        consume()
        start = end + 1
        if (messages.length >= limit || offset - (cursor || 0) >= 4 * 1024 * 1024) {
          return { messages, cursor: offset < (await stat(file)).size ? offset : null }
        }
      }
      append(chunk.subarray(start))
    }
    consume()
    return { messages, cursor: null }
  } finally { input.destroy() }
}

async function readJson(file) {
  try { return JSON.parse(await readFile(file,'utf8')) } catch { return {} }
}
function parse(value, fallback) {
  if (typeof value === 'string') { try { value=JSON.parse(value) } catch {} }
  return Array.isArray(value) ? value : fallback
}
async function projectSettings(base,storage) {
  const dir=path.join(base,'config','projects')
  const files=await readdir(dir,{withFileTypes:true}).catch(()=>[])
  const projects=[]
  for(const entry of files) {
    if(!entry.isFile() || !entry.name.endsWith('.json')) continue
    const project=await readJson(path.join(dir,entry.name))
    if (!project?.id || !project.name || project.sidecar) continue
    const roots=parse(project.projectResources?.resources,[]).map(resource=>
      workspace(resource?.gitFolder?.folderUri || resource?.folder?.folderUri || resource?.folderUri)).filter(Boolean)
    projects.push({id:'antigravity:'+project.id,name:String(project.name),roots})
  }
  const prefs=storage ? await readJson(storage) : {}
  const priority=ids=>ranks(parse(ids,[]).map(id=>'antigravity:'+id))
  return {projects,pins:priority(prefs?.pinnedProjectIds),order:priority(prefs?.projectsOrder),
    sort:prefs?.projectsFolderSortBy || (prefs?.projectsOrder?'manual':'last_updated')}
}

function shortTitle(text) {
  if (!text) return '未命名会话'
  const title = text.replace(/\s+/g,' ').slice(0,160)
  // Even a short USER_REQUEST can be a slice of multi-MiB metadata in V8.
  return Buffer.from(title, 'utf16le').toString('utf16le')
}

function createAntigravity(base, storage) {
  if(!base) {
    base=path.join(process.env.GEMINI_CLI_HOME || homedir(),'.gemini')
    const appData=process.env.APPDATA || (process.platform==='darwin' ? path.join(homedir(),'Library','Application Support') : process.env.XDG_CONFIG_HOME || path.join(homedir(),'.config'))
    storage=path.join(appData,'Antigravity','app_storage.json')
  }
  let records = new Map()
  async function list() {
    const next = new Map()
    const sessions = []
    const prefs=await projectSettings(base,storage)
    let available = !!prefs.projects.length
    let desktopIndex = false
    for (const folder of ['antigravity','antigravity-cli','antigravity-insiders']) {
      const root = path.join(base, folder)
      const ids = await readdir(path.join(root, 'brain')).catch(() => [])
      let rows = []
      try {
        rows = summaries(root)
        available = true
        if (folder === 'antigravity') desktopIndex = true
      } catch { /* older builds only have logs */ }
      const known = new Set(rows.map(row => row.id))
      for (const id of ids) if (!known.has(id)) rows.push({ id })
      for (const row of rows) {
        const { id } = row
        if (!uuid.test(id) || row.nesting_depth > 0) continue
        const existing = next.get(id)
        if (existing?.file) continue
        const log = await transcript(root, id)
        if (existing) {
          // An additional log may fill in missing text, but must not overwrite desktop metadata.
          if (log) {
            existing.file = log.file
            sessions[existing.index].summaryOnly = false
          }
          continue
        }
        if (!log && !row.step_count && !row.title && !row.preview && !row.projectId) continue
        let title = row.title?.trim() || row.preview?.trim()
        let titleRevision
        if (!title && log) {
          // Cache only the short fallback title for this exact file revision.
          // Rebuild membership and desktop metadata on every refresh.
          const { dev, ino, size, mtimeMs, ctimeMs } = log.info
          titleRevision = [dev, ino, size, mtimeMs, ctimeMs].join(':')
          const previous = records.get(id)
          if (previous?.file === log.file && previous.titleRevision === titleRevision) {
            title = previous.title
          } else {
            const page = await readPage(log.file, 0, true, 1).catch(() => null)
            if (!page) titleRevision = undefined
            title = page?.messages[0]?.blocks[0]?.text
          }
        }
        const roots=parse(row.workspace_uris,[]).map(workspace).filter(Boolean)
        const session = {
          id, title: shortTitle(title),
          workspace: roots[0] || '', roots, nativeProject:row.projectId,
          updatedAt: Date.parse(row.last_modified_time?.replace(' ', 'T')) || log?.info.mtimeMs || 0,
          ...(desktopIndex && (folder !== 'antigravity' || !known.has(id)) && { supplemental: true }),
          summaryOnly: !log, canResume: folder === 'antigravity-cli'
        }
        next.set(id, { index: sessions.length, file: log?.file, titleRevision, title: titleRevision && session.title })
        sessions.push(session)
      }
    }
    records = next
    const data=directoryProjects('antigravity',sessions,prefs.projects)
    data.projects=orderProjects(data.projects,data.sessions,prefs.sort,prefs.pins,prefs.order)
      .sort((a,b) => Number(!!a.supplemental) - Number(!!b.supplemental))
    return { available: available || !!next.size, ...data }
  }
  async function read(id, cursor, finalOnly, latest) {
    const file = records.get(id)?.file
    if (!file) throw Error('Antigravity 只提供了摘要，未找到本地可读的对话记录。')
    if(latest) return readJsonTail(file,cursor,row=>{
      const item=message(row,finalOnly)
      const sourceId=row.stepId||row.step_id||row.timestamp
      return item && typeof sourceId==='string'?{...item,sourceId}:item
    },finalOnly?20:40)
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
