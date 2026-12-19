const fs = require('node:fs/promises')
const path = require('node:path')
const { homedir } = require('node:os')
const { createHash, randomUUID } = require('node:crypto')
const { findHarness } = require('./harness-cli.cjs')
const { events: codexEvents } = require('./codex-hook.cjs')

const label = 'Harness Sessions · Codex 状态'
const own = h => h?.type === 'command' && h.statusMessage === label &&
  typeof h.command === 'string' && h.command.endsWith(' --hmck-session-status')

async function contents(file) {
  try {
    const info = await fs.lstat(file)
    if (!info.isFile() || info.size > 4 * 1024 * 1024) throw Error('请检查配置文件的类型和大小。')
    return await fs.readFile(file, 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return null
  }
}

function command(node, script, claude=false) {
  if (!node || !path.isAbsolute(node) || (process.platform === 'win32' && !/\.exe$/i.test(node))) {
    throw Error('未找到 Node.js 可执行文件。请安装 Node.js 后重试。')
  }
  if (claude && process.platform==='win32') {
    const quote=p=>"'"+p.replaceAll("'","''")+"'"
    if (/[\r\n\0]/.test(node+script))throw Error('路径不受支持。')
    return '& '+quote(node)+' '+quote(script)+' --hmck-claude-status'
  }
  const quote = value => {
    if (/[\r\n\0]/.test(value)) throw Error('路径不受支持。')
    if (process.platform === 'win32') return "'" + value.replaceAll("'", "''") + "'"
    return "'" + value.replaceAll("'", "'\\''") + "'"
  }
  if (process.platform === 'win32' && /^[A-Za-z]:[\\/\w.~-]+$/.test(node) && !/["%$`!]/.test(script)) {
    return node.replaceAll('\\','/') + ' "' + script.replaceAll('\\','/') + '" --hmck-session-status'
  }
  if (claude) return quote(node)+' '+quote(script)+' --hmck-claude-status'
  const prefix = process.platform === 'win32' ? '& ' : ''
  return prefix + quote(node) + ' ' + quote(script) + ' --hmck-session-status'
}

async function manageHooks(native, dir, action, home = process.env.CODEX_HOME || path.join(homedir(), '.codex'), detect = findHarness, agent='codex', generation=1) {
  const claude=agent==='claude'
  const title=claude?'Claude Code':'Codex'
  const label=claude?'Harness Sessions · Claude Code 状态':'Harness Sessions · Codex 状态'
  const own=h=>h?.type==='command'&&h.statusMessage===label&&typeof h.command==='string'&&
    h.command.endsWith(claude?' --hmck-claude-status':' --hmck-session-status')
  const matchers=claude?require('./claude-hook.cjs').events:null
  const events=claude?Object.keys(matchers):codexEvents
  const filename=claude?'settings.json':'hooks.json'
  if(claude && action==='ensure')throw Error('Claude Code 需手动配置。')
  // Even an older client requesting automatic registration cannot change a
  // shared agent configuration on behalf of the new profile.
  if(generation===2 && action==='ensure')action='status'
  const auto = action === 'ensure'
  if (!['ensure','status','install','remove'].includes(action) || !path.isAbsolute(home)) throw Error('无效的 Hook 请求或配置目录。')
  const file = path.join(home, filename)
  const marker = path.join(dir, 'hooks', createHash('sha256').update(path.resolve(home)).digest('hex')+'.json')
  const previous = claude ? {} : JSON.parse(await contents(marker) || '{}')
  if (auto && (previous.removed || !await fs.stat(home).catch(()=>null) || !(await detect('codex')).file)) return {present:false}
  const original = await contents(file)
  let config
  try { config = original === null ? {} : JSON.parse(original.replace(/^\uFEFF/, '')) }
  catch { throw Error('无法解析 '+filename+'，未修改。') }
  const object = v => v && typeof v === 'object' && !Array.isArray(v)
  if (!object(config) || ('hooks' in config && !object(config.hooks))) throw Error(filename+' 格式异常，未修改。')
  const hooks = config.hooks ||= {}
  const installed = []
  const prefix = agent + (generation===2 ? '-v2-hook-' : '-hook-')
  const target = path.join(dir,'hooks',prefix)
  const normalize = s => process.platform==='win32' ? s.replaceAll('\\','/').toLowerCase() : s
  const foreign = h => {
    if (!own(h)) return false
    if (generation!==2) return h.command.includes(agent+'-v2-hook-')
    const cmd = normalize(h.command.replaceAll("''","'").replaceAll("'\\''","'"))
    return !['"',"'"].some(quote=>cmd.includes(quote+normalize(target)))
  }
  for (const name of events) {
    if (!(name in hooks)) continue
    if (!Array.isArray(hooks[name]) || hooks[name].some(group => !Array.isArray(group?.hooks))) {
      throw Error('无法合并 ' + name + '，请检查 hooks.json。')
    }
    if (hooks[name].some(group=>group.hooks.some(foreign))) {
      const note='另一个版本或配置目录已注册状态 Hook，请在原版本中管理。'
      if (action==='status'||auto) return {present:true,foreign:true,note}
      throw Error(note)
    }
    hooks[name] = hooks[name].filter(group => {
      if (!group.hooks.some(own)) return true
      installed.push(name)
      group.hooks = group.hooks.filter(h => !own(h))
      return group.hooks.length > 0
    })
    if (installed.includes(name) && !hooks[name].length) delete hooks[name]
  }
  const present = installed.length > 0
  if (action === 'status' || (action === 'remove' && !present)) return {present}
  if (auto && previous.registered && installed.length !== events.length) return {present}
  const install = auto || action === 'install'
  const source = await fs.readFile(path.join(__dirname,agent+'-hook.cjs'), 'utf8')
  const digest = createHash('sha256').update(source).digest('hex').slice(0,16)
  const script = target + digest + '.cjs'
  const cmd = install ? command((await detect('node')).file, script, claude) : ''
  if (install) {
    for (const name of events) {
      const groups = hooks[name] ||= []
      if (!claude && groups.some(g => g.hooks.some(h => /harness-sessions[\\/]codex-hook\.cjs/i.test(h.command)))) {
        throw Error('检测到手动配置的会话 Hook，请先核对并移除旧条目，避免重复执行。')
      }
      // Avoid starting another process before every tool invocation.
      const match = claude ? (matchers[name]?{matcher:matchers[name]}:{}) : name === 'PreToolUse' ? {matcher:'^request_user_input$'} : {}
      groups.push({...match,hooks:[{type:'command',command:cmd,statusMessage:label,timeout:3,
        ...(claude && process.platform==='win32' && {shell:'powershell'}),
        ...(!claude && name === 'PostToolUse' && {async:true})}]})
    }
  }
  const remember = async () => {
    await fs.mkdir(path.dirname(marker),{recursive:true,mode:0o700})
    const tmp = marker+'.'+randomUUID()
    await fs.writeFile(tmp,JSON.stringify(install ? {registered:true} : {removed:true}),{flag:'wx',mode:0o600})
    await fs.rename(tmp,marker)
  }
  if (auto && present) {
    const before = JSON.parse(original.replace(/^\uFEFF/, '')).hooks
    if (events.every(name=>JSON.stringify(before[name])===JSON.stringify(hooks[name])) && await contents(script)===source) {
      if (!previous.registered) await remember()
      return {present}
    }
    if (!previous.registered && installed.length !== events.length) return {present}
  }
  const result = auto ? {response:1} : await native('confirm', {
    type:'question', title:'Harness Sessions', message: install ? '安装 '+title+' 状态 Hook？' : '移除会话工具的 '+title+' Hook？',
    detail:[file, install ? cmd : '', events.join(' · '), install ?
      '在本机记录会话状态、时间和轮次标识，不保存正文，不参与审批。请在 '+title+' 中核对启用状态。' :
      '保留其他工具的 Hook 和原有会话。', '修改前备份已有配置，不更改信任设置。'].filter(Boolean).join('\n\n'),
    buttons:['取消', install ? '安装' : '移除'], defaultId:0, cancelId:0, noLink:true
  })
  if (result?.response !== 1) return {present}
  if (install) {
    await fs.mkdir(path.dirname(script), {recursive:true,mode:0o700})
    if (await contents(script) === null) await fs.writeFile(script,source,{flag:'wx',mode:0o600})
    if (await contents(script) !== source) throw Error('Hook 脚本内容与预期不符，未修改配置。')
  }
  await fs.mkdir(home,{recursive:true,mode:0o700})
  const tmp = file + '.' + randomUUID() + '.tmp'
  try {
    await fs.writeFile(tmp,JSON.stringify(config,null,2)+'\n',{flag:'wx',mode:0o600})
    if (original !== null) await fs.writeFile(file+'.hmck-'+randomUUID()+'.bak',original,{flag:'wx',mode:0o600})
    if (await contents(file) !== original) throw Error('确认期间 '+filename+' 已被修改，请重新核对。')
    await fs.rename(tmp,file)
  } finally { await fs.unlink(tmp).catch(()=>{}) }
  if(!claude)await remember()
  return {present:install,changed:true}
}

function describeHooks(rows,file) {
  const canonical = p=>{try{return require('node:fs').realpathSync.native(p)}catch{return path.resolve(p)}}
  const expected=canonical(file)
  const ours = rows.filter(h=>h.sourcePath && canonical(h.sourcePath)===expected && own({...h,type:h.handlerType}))
  const active = new Set(ours.filter(h=>h.enabled && ['trusted','managed'].includes(h.trustStatus)).map(h=>h.eventName))
  if (!ours.length) return '已注册，Codex 尚未识别，请重新加载钩子'
  if (ours.some(h=>h.trustStatus==='modified')) return '定义已更新，请在 Codex 重新审核'
  if (active.size===codexEvents.length) return '实时状态已启用'
  if (active.size) return '已启用 '+active.size+'/'+codexEvents.length+' · 在 Codex 中审核其余项'
  return ours.every(h=>!h.enabled)?'已在 Codex 禁用':'待在 Codex 的「钩子」或 /hooks 中审核启用'
}

async function status(home=process.env.CODEX_HOME || path.join(homedir(),'.codex')) {
  try {
    const cli=await findHarness('codex')
    if(cli.file){
      const result=await require('./codex-history.cjs').withAppServer(cli.file,call=>call('hooks/list',{cwds:[home]}))
      return describeHooks(result.data.flatMap(r=>r.hooks),path.join(home,'hooks.json'))
    }
  } catch { /* Older CLIs may not expose hook metadata. */ }
  return '已注册，暂时无法确认启用状态'
}
module.exports = { manageHooks, describeHooks, status }
