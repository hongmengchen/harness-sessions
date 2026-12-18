const path = require('node:path')
const { execFile } = require('node:child_process')
const { mkdirSync } = require('node:fs')
const { promisify } = require('node:util')
const exec = promisify(execFile)
const { createHarnessHistory } = require('./harness-history.cjs')
async function git(folder, args) {
  const { stdout } = await exec('git', ['-C', folder, ...args], { timeout: 20000, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' } })
  return stdout.trim()
}

exports.start = async ({ handle, dir, emit }) => {
    const fs = require('node:fs/promises')
    let settings = {}
    const notes = require('./notebook.cjs').notebook(dir,emit,()=>settings.noteAutoSort!==false)
    handle('notebook', (_,action,session,data)=>notes(action,session,data))
    handle('session.announced',(_,provider,id,revision)=>notes('announced',{provider,id},{revision}))
    handle('session.reminder', (_,provider,id)=>notes('reminder',{provider,id}))
    handle('antigravity-hooks', async (native,action)=>{
      const result=await require('./antigravity-hook.cjs').manage(native,dir,action)
      if(result.changed)emit('antigravity-hooks',result)
      return result
    })
    const file = path.join(dir, 'settings.json')
    mkdirSync(dir, { recursive: true })
    try { settings = JSON.parse(await fs.readFile(file, 'utf8')) }
    catch (err) { if (err.code !== 'ENOENT') throw err }
    async function change(key, value, event) {
      const next = { ...settings, [key]: value }
      await fs.writeFile(file + '.tmp', JSON.stringify(next))
      await fs.rename(file + '.tmp', file)
      settings = next
      emit(event, value)
    }
    handle('mode', async (_, value, migrate) => {
      if (typeof value === 'boolean' && (!migrate || settings.finalOnly === undefined)) await change('finalOnly',value,'mode')
      return settings.finalOnly ?? true
    })
    handle('list-view', async (_, value) => {
      if (value === 'projects' || value === 'recent') await change('listView',value,'list-view')
      return settings.listView === 'recent' ? 'recent' : 'projects'
    })
    handle('note-auto-sort', async (_, value) => {
      if(typeof value==='boolean' && value!==(settings.noteAutoSort!==false)) await change('noteAutoSort',value,'note-auto-sort')
      return settings.noteAutoSort!==false
    })
    handle('session-content-default', async (_, value) => {
      if(typeof value==='boolean' && value!==(settings.showSessionContent!==false)) await change('showSessionContent',value,'session-content-default')
      return settings.showSessionContent!==false
    })

    handle('codex-hooks', async (native, action) => {
      const hooks = require('./codex-hook-settings.cjs')
      const result = await hooks.manageHooks(native, dir, action)
      if (action==='status' && result.present) result.note = await hooks.status()
      if (result.changed) emit('codex-hooks', result)
      return result
    })

    handle('claude-hooks',async (native,action)=>{
      const home=process.env.CLAUDE_CONFIG_DIR || path.join(require('node:os').homedir(),'.claude')
      const result=await require('./codex-hook-settings.cjs').manageHooks(native,dir,action,home,undefined,'claude')
      if(result.changed)emit('claude-hooks',result)
      return result
    })
    handle('session.signals',(_,since)=>require('./codex-index.cjs').turnSignals(since))

    // Reuse the existing catalog refresh. Only titles and identifiers reach the tray.
    const previews = new Map()
    function updatePreview(id, sessions) {
      previews.set(id, sessions.filter(s => !s.archived && Number.isFinite(s.updatedAt))
        .sort((a,b) => b.updatedAt - a.updatedAt).slice(0,5)
        .map(s => ({ agent:id, id:s.id, title:s.title, updatedAt:s.updatedAt })))
    }
    function publishPreview() {
      emit('session-tray', [...previews.values()].flat().sort((a,b) => b.updatedAt - a.updatedAt).slice(0,5))
    }
    const harnessHistory = createHarnessHistory({ git })
  handle('locate',async (_,agent,id)=>{
    const {providers}=await harnessHistory.list()
    let page=providers.find(p=>p.id===agent)
    const seen=new Set()
    while(page){
      const session=page.sessions.find(s=>s.id===id)
      if(session)return session
      const key=JSON.stringify(page.cursor)
      if(page.cursor==null||seen.has(key))break
      seen.add(key)
      page=await harnessHistory.more(agent,page.cursor,'')
    }
    throw Error('找不到对应的本地会话')
  })
  handle('harness-list', async (_, scope) => {
    const data = await harnessHistory.list()
    for (const provider of data.providers) updatePreview(provider.id, provider.sessions)
    publishPreview()
    if (scope === 'archived') return { ...data, providers: await harnessHistory.archived(data.providers) }
    if (scope === 'active') return { ...data, providers: data.providers.map(p => ({
      ...p, sessions: p.sessions.filter(s => !s.archived), cursor: null
    })) }
    return data
  })
  handle('harness-recent', async () => {
    const page = await harnessHistory.recent()
    if (page) { updatePreview('codex', page.sessions); publishPreview() }
    return page
  })
  handle('harness-overview', () => harnessHistory.overview())
  handle('harness-more', (event, provider, cursor, search) => {
    return harnessHistory.more(provider, cursor, search)
  })
  handle('harness-read', (event, provider, id, cursor, finalOnly, direction) => {
    return harnessHistory.read(provider, id, cursor, finalOnly === true, direction === 'latest')
  })
  handle('session.associations', () => harnessHistory.associations())
  handle('session.check', (native,provider,id,updatedAt)=>harnessHistory.change(native,provider,id,'check',updatedAt))
  handle('harness-change', async (native, provider, id, action, updatedAt) => {
    if(action==='check') throw Error('无效操作')
    const changed = await harnessHistory.change(native, provider, id, action, updatedAt)
    if (changed) {
      previews.set(provider, (previews.get(provider) || []).filter(s => s.id !== id))
      publishPreview()
      emit('session-changed', { provider, id, action })
    }
    return changed
  })
  handle('harness-inspect', (event, provider, id) => {
    return harnessHistory.inspect(provider, id)
  })
  handle('harness-copy-ref', (event, ref) => {
    if (typeof ref !== 'string' || !ref || ref.length > 4096 || /[\u0000-\u0020\u007f]/.test(ref)) throw new Error('无法复制该引用。')
    return event('copy',ref)
  })
  handle('note-copy', (native, text) => {
    if(typeof text!=='string'||!text.trim()||text.includes('\0')||Buffer.byteLength(text,'utf8')>1024*1024)throw Error('待办内容为空或过大，无法复制。')
    return native('copy',text)
  })
  handle('open-project', (_, folder, target) => require('./open-project.cjs').openProject(folder, target))
  handle('harness-open-link', async (event, href) => {
    const url = typeof href === 'string' && href.length <= 2048 && /^https?:\/\//i.test(href) ? URL.parse(href) : null
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('无法打开该链接。')
    return event('external',url.href)
  })
}
