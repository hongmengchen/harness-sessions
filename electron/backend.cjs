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
    const file = path.join(dir, 'settings.json')
    mkdirSync(dir, { recursive: true })
    let finalOnly
    try { finalOnly = JSON.parse(await fs.readFile(file, 'utf8')).finalOnly }
    catch (err) { if (err.code !== 'ENOENT') throw err }
    handle('mode', async (_, value, migrate) => {
      if (typeof value === 'boolean' && (!migrate || finalOnly === undefined)) {
        await fs.writeFile(file + '.tmp', JSON.stringify({finalOnly:value}))
        await fs.rename(file + '.tmp', file)
        finalOnly = value
        emit('mode',value)
      }
      return finalOnly ?? true
    })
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
  handle('harness-list', event => {
    return harnessHistory.list()
  })
  handle('harness-recent', event => {
    return harnessHistory.recent()
  })
  handle('harness-more', (event, provider, cursor, search) => {
    return harnessHistory.more(provider, cursor, search)
  })
  handle('harness-read', (event, provider, id, cursor, finalOnly) => {
    return harnessHistory.read(provider, id, cursor, finalOnly === true)
  })
  handle('harness-inspect', (event, provider, id) => {
    return harnessHistory.inspect(provider, id)
  })
  handle('harness-copy-ref', (event, ref) => {
    if (typeof ref !== 'string' || !ref || ref.length > 4096 || /[\u0000-\u0020\u007f]/.test(ref)) throw new Error('无法复制该引用。')
    return event('copy',ref)
  })
  handle('harness-open-link', async (event, href) => {
    const url = typeof href === 'string' && href.length <= 2048 && /^https?:\/\//i.test(href) ? URL.parse(href) : null
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('无法打开该链接。')
    return event('external',url.href)
  })
}
