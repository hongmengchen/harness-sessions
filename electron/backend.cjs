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

exports.start = async ({ handle, dir, emit, createHistory=createHarnessHistory, generation=1 }) => {
    const fs = require('node:fs/promises')
    let settings = {}
    const notes = require('./notebook.cjs').notebook(dir,emit,()=>settings.noteAutoSort!==false)
    handle('notebook', (_,action,session,data)=>notes(action,session,data))
    handle('session.announced',(_,provider,id,revision)=>notes('announced',{provider,id},{revision}))
    handle('session.reminder', (_,provider,id)=>notes('reminder',{provider,id}))
    handle('antigravity-hooks', async (native,action)=>{
      const result=await require('./antigravity-hook.cjs').manage(native,dir,action,undefined,undefined,generation)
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
      if (typeof value === 'boolean' && (!migrate || (generation===1 && settings.finalOnly === undefined))) await change('finalOnly',value,'mode')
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
    const notePin = () => ({enabled:settings.notePin?.enabled===true,pendingOnly:settings.notePin?.pendingOnly===true,onePerNote:settings.notePin?.onePerNote===true})
    handle('note-pin', async (_, update) => {
      if(update!==undefined){
        const current=notePin()
        if(!update || typeof update!=='object' || Array.isArray(update) || Object.keys(update).some(key=>!Object.hasOwn(current,key)||typeof update[key]!=='boolean')) throw Error('无效的笔记置顶设置')
        const next={...current,...update}
        if(Object.keys(current).some(key=>current[key]!==next[key]))await change('notePin',next,'note-pin')
      }
      return notePin()
    })
    handle('session-content-default', async (_, value) => {
      if(typeof value==='boolean' && value!==(settings.showSessionContent!==false)) await change('showSessionContent',value,'session-content-default')
      return settings.showSessionContent!==false
    })

    handle('codex-hooks', async (native, action) => {
      const hooks = require('./codex-hook-settings.cjs')
      const result = await hooks.manageHooks(native, dir, action, undefined, undefined, 'codex', generation)
      if (action==='status' && result.present && !result.foreign) result.note = await hooks.status()
      if (result.changed) emit('codex-hooks', result)
      return result
    })

    handle('claude-hooks',async (native,action)=>{
      const home=process.env.CLAUDE_CONFIG_DIR || path.join(require('node:os').homedir(),'.claude')
      const result=await require('./codex-hook-settings.cjs').manageHooks(native,dir,action,home,undefined,'claude',generation)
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
    const harnessHistory = createHistory({ git, ...(generation===2 && {eventsDir:dir}) })
  async function locate(agent,id){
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
  }
  handle('locate',(_,agent,id)=>locate(agent,id))
  // Only the host may call session.* methods. Return metadata, never note bodies.
  handle('session.context',async (_,action,data={})=>{
    if(action==='summary'){
      const session=await locate(data.provider,data.id)
      const note=await notes('summary',{provider:data.provider,id:data.id})
      return {provider:data.provider,id:data.id,title:session.title,...note}
    }
    if(action!=='search'||typeof data.query!=='string'||data.query.length>256 ||
      (data.provider&&!['codex','claude','antigravity'].includes(data.provider)))throw Error('无效的会话查询')
    const term=data.query.trim().toLocaleLowerCase()
    const {providers}=await harnessHistory.list()
    const sources=providers.filter(p=>!data.provider||p.id===data.provider)
    let incomplete=sources.some(p=>p.status!=='ready'||(p.cursor!=null&&!p.indexed))
    const extra=[]
    if(term)for(const p of sources.filter(p=>p.status==='ready'&&p.cursor!=null&&!p.indexed)){
      let cursor=p.cursor
      try{
        for(let i=0;i<3&&cursor!=null;i++){
          const page=await harnessHistory.more(p.id,cursor,data.query)
          extra.push({...p,sessions:page.sessions})
          cursor=page.cursor
        }
        if(cursor!=null)incomplete=true
      }catch{incomplete=true}
    }
    const seen=new Set()
    const rows=[...sources,...extra].flatMap(p=>(p.sessions||[]).filter(s=>!s.archived).map(s=>({
      provider:p.id,id:s.id,title:String(s.title||'未命名会话').slice(0,240),workspace:String(s.workspace||'').slice(0,1024),updatedAt:s.updatedAt
    }))).filter(s=>!term||[s.title,s.workspace].some(v=>v.toLocaleLowerCase().includes(term)))
      .filter(s=>{const key=s.provider+':'+s.id;if(seen.has(key))return false;seen.add(key);return true})
      .sort((a,b)=>(b.updatedAt||0)-(a.updatedAt||0))
    return {items:rows.slice(0,50),more:rows.length>50,
      incomplete}
  })
  handle('pet-selection',(_,selection)=>{
    if(selection!==null && (!selection||!['codex','claude','antigravity'].includes(selection.provider)||
      typeof selection.id!=='string'||!selection.id||selection.id.length>512||/[\0-\x1f]/.test(selection.id)))throw Error('无效的会话选择')
    emit('pet-selection',selection&&{provider:selection.provider,id:selection.id})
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
  handle('note-copy-image',async (native,session,src,base64) => {
    if(typeof src!=='string'||!/^assets\/[a-f0-9]{64}\.(png|jpeg|webp)$/.test(src)||
       typeof base64!=='string'||!base64||base64.length>Math.ceil(32*1024*1024/3)*4)throw Error('图片无效或过大，无法复制。')
    // Resolve and verify this note's attachment before requesting a clipboard write.
    await notes('asset',session,{src})
    if(generation===2 && base64.length>=16*1024*1024)throw Error('图片过大，无法复制。')
    return native('copy-image',base64)
  })
  handle('open-project', (_, folder, target) => require('./open-project.cjs').openProject(folder, target))
  handle('harness-open-link', async (event, href) => {
    const url = typeof href === 'string' && href.length <= 2048 && /^https?:\/\//i.test(href) ? URL.parse(href) : null
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('无法打开该链接。')
    return event('external',url.href)
  })
}
