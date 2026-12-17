const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const hash = value => createHash('sha256').update(value).digest('hex')
const limit = 1024 * 1024
const formats = { png:'89504e470d0a1a0a', jpeg:'ffd8ff', webp:'52494646' }
const absent = e => { if(e.code!=='ENOENT') throw e }
function key({provider,id}) {
  if(!['codex','claude','antigravity'].includes(provider) || typeof id!=='string' || !id || id.length>512 || /[\0-\x1f]/.test(id)) throw Error('会话标识无效')
  return hash(JSON.stringify([provider,id]))
}
async function inspect(file,dir=false) {
  const stat = await fs.lstat(file).catch(absent)
  if(stat && (dir ? !stat.isDirectory() : !stat.isFile() || stat.nlink!==1)) throw Error('不支持链接或异常的笔记路径')
  return stat
}
async function folder(dir,create) {
  if(create) await fs.mkdir(dir,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e})
  return !!await inspect(dir,true)
}
async function read(file,max=limit) {
  const stat=await inspect(file)
  if(!stat)return ''
  if(stat.size>max)throw Error('笔记或附件过大')
  return fs.readFile(file,'utf8')
}
async function atomic(file,text,expected) {
  const tmp=file+'.'+randomUUID()
  try {
    await fs.writeFile(tmp,text,{mode:0o600,flag:'wx'})
    // Windows readers can briefly hold the destination without delete sharing.
    // Keep the original intact and recheck its contents before every retry.
    for(let attempt=0;;attempt++){
      if(expected!==undefined && hash(await read(file))!==expected)throw Error('文件已变化，请重新加载')
      try { await fs.rename(tmp,file);break }
      catch(e){
        if(attempt>=5 || !['EPERM','EACCES','EBUSY'].includes(e.code))throw e
        await require('node:timers/promises').setTimeout(25*2**attempt)
      }
    }
  } finally { await fs.unlink(tmp).catch(absent) }
}
function validImage(bytes,ext) {
  return Object.hasOwn(formats,ext) && bytes.length<=8*limit &&
    bytes.subarray(0,8).toString('hex').startsWith(formats[ext]) &&
    (ext!=='webp'||bytes.toString('ascii',8,12)==='WEBP')
}

exports.notebook = function notebook(dir,emit=()=>{},autoSort=()=>true) {
  const root=path.join(dir,'notes')
  const cache=new Map()
  async function location(session,create=false) {
    const sub=path.join(root,key(session))
    if(await folder(root,create))await folder(sub,create)
    return sub
  }
  async function load(sub) {
    const file=path.join(sub,'note.md')
    const body=await read(file)
    const meta=JSON.parse(await read(path.join(sub,'session.json'),65536)||'{}')
    const revision=hash(body)
    const {checklist}=await import('./note-markdown.mjs')
    const items=checklist(body)
    return {body,revision,items,reviewed:meta.reviewed===revision,meta}
  }
  async function list(query='') {
    const rows=[]
    if(!await folder(root))return rows
    const term=String(query).toLowerCase().trim()
    const keys=(await fs.readdir(root)).filter(k=>/^[a-f0-9]{64}$/.test(k))
    const seen=new Set(keys)
    for(const k of cache.keys())if(!seen.has(k))cache.delete(k)
    for(const k of keys){
      const sub=path.join(root,k)
      try{
        if(!await folder(sub))continue
        const stat=await inspect(path.join(sub,'note.md'))
        if(!stat?.size)continue
        const info=await inspect(path.join(sub,'session.json'))
        const stamp=[stat.mtimeMs,stat.ctimeMs,stat.size,info?.mtimeMs].join(':')
        if(cache.get(k)?.stamp!==stamp){
          const {body,meta,revision,items}=await load(sub)
          if(key(meta)!==k || !body.trim())continue
          const {provider,id,title,workspace}=meta
          const text=[title,workspace,body].join('\n').toLowerCase()
          cache.set(k,{stamp,text,row:{provider,id,title,workspace,revision,items,updated:stat.mtimeMs}})
        }
        const entry=cache.get(k)
        if(entry.text.includes(term)) rows.push(entry.row)
      }catch{rows.push({error:'有笔记无法读取，请检查笔记文件及其目录。'})}
    }
    return rows.sort((a,b)=>b.updated-a.updated)
  }
  async function call(action,session={},data={}) {
    if(action==='list')return list(data?.query)
    const sub=await location(session,['save','image'].includes(action))
    if(action==='image'||action==='asset'){
      const assets=path.join(sub,'assets')
      if(!await folder(assets,action==='image'))throw Error('附件目录不存在')
      if(action==='image'){
        const {ext,base64}=data
        if(typeof base64!=='string'||base64.length>12*limit)throw Error('图片不能超过 8 MB')
        const bytes=Buffer.from(base64,'base64')
        if(!validImage(bytes,ext))throw Error('请使用 PNG、JPEG 或 WebP 图片，最大 8 MB')
        const name=hash(bytes)+'.'+ext
        const file=path.join(assets,name)
        if(!await inspect(file))await atomic(file,bytes)
        return 'assets/'+name
      }
      const match=/^assets\/([a-f0-9]{64})\.(png|jpeg|webp)$/.exec(data.src)
      if(!match)throw Error('附件路径无效')
      const file=path.join(assets,match[1]+'.'+match[2])
      const stat=await inspect(file)
      if(!stat||stat.size>8*limit)throw Error('找不到对应附件')
      const bytes=await fs.readFile(file)
      if(hash(bytes)!==match[1]||!validImage(bytes,match[2]))throw Error('图片校验失败')
      return 'data:image/'+match[2]+';base64,'+bytes.toString('base64')
    }
    if(action==='get'||action==='reminder'){
      const note=await load(sub)
      if(action==='get')return note
      if(!note.body.trim())return null
      if(note.items.length){
        const count=note.items.filter(t=>!t.done).length
        return count?{count}:null
      }
      return note.reviewed||note.meta.announced===note.revision?null:{count:0,revision:note.revision}
    }
    if(!['save','toggle','review','announced'].includes(action))throw Error('笔记操作无效')
    // A single per-user worker serializes notebook writes. Protect direct callers too.
    const lock=path.join(sub,'.editing')
    try { await fs.mkdir(lock) }
    catch(e) {
      if(e.code!=='EEXIST')throw e
      const info=await inspect(lock,true)
      if(!info||Date.now()-info.mtimeMs<60000)throw Error('另一窗口正在写入，请稍后重试')
      await fs.rmdir(lock)
      await fs.mkdir(lock)
    }
    try{
      const note=await load(sub)
      if(action==='announced'){
        if(note.revision!==data.revision||note.items.length||!note.body.trim())return
        await atomic(path.join(sub,'session.json'),JSON.stringify({...note.meta,announced:note.revision}))
        return
      }
      if(note.revision!==data.revision)throw Error('笔记已在其他窗口修改，请保留草稿并重新加载')
      let body=note.body
      if(action==='toggle'){
        const item=note.items.find(t=>t.pos===data.pos)
        if(!item)throw Error('待办已变化，请刷新')
        const {toggleTask}=await import('./note-markdown.mjs')
        const result=toggleTask(body,item.pos,autoSort())
        if(!result)throw Error('待办已变化，请刷新')
        body=result.body
      }
      if(action==='save')body=data.body
      if(typeof body!=='string'||Buffer.byteLength(body)>limit)throw Error('单篇笔记不能超过 1 MB')
      const meta={provider:session.provider,id:session.id,
        title:String(session.title||note.meta.title||'未命名会话').slice(0,512),
        workspace:String(session.workspace||note.meta.workspace||'').slice(0,2048),
        announced:note.meta.announced,
        reviewed:action==='review'?note.revision:note.meta.reviewed}
      const file=path.join(sub,'note.md')
      if(hash(await read(file))!==note.revision)throw Error('文件已变化，请重新加载')
      await atomic(path.join(sub,'session.json'),JSON.stringify(meta))
      if(body!==note.body)await atomic(file,body,note.revision)
      cache.delete(key(session))
      const result=await load(sub)
      emit('notes-changed',{provider:session.provider,id:session.id,revision:result.revision})
      return result
    } finally { await fs.rmdir(lock) }
  }
  return call
}
