const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const hash = value => createHash('sha256').update(value).digest('hex')
const limit = 1024 * 1024
const formats = { png:'89504e470d0a1a0a', jpeg:'ffd8ff', webp:'52494646' }
const absent = e => { if(e.code!=='ENOENT') throw e }
const locks = new Map()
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
  const identity=session=>({provider:session.provider,id:session.id,
    title:String(session.title||'未命名会话').slice(0,512),workspace:String(session.workspace||'').slice(0,2048)})
  async function links() {
    const text=await read(path.join(root,'links.json'),4*limit)
    const entries=text?JSON.parse(text):[]
    if(!Array.isArray(entries))throw Error('笔记关联数据无效，请检查备份')
    entries.byId=new Map()
    entries.byOwner=new Map()
    for(const entry of entries){
      const id=key(entry)
      if(entries.byId.has(id)||!/^[a-f0-9]{64}$/.test(entry.owner)||id===entry.owner)throw Error('笔记关联数据无效，请检查备份')
      entries.byId.set(id,entry)
      if(!entries.byOwner.has(entry.owner))entries.byOwner.set(entry.owner,[])
      entries.byOwner.get(entry.owner).push(entry)
    }
    return entries
  }
  const ownerOf=(session,entries)=>entries.byId.get(key(session))?.owner||key(session)
  const members=(owner,meta,entries)=>{
    const original=identity(meta)
    return [...(ownerOf(original,entries)===owner?[original]:[]),
      ...(entries.byOwner.get(owner)||[]).filter(entry=>key(entry)!==key(original)).map(identity)]
  }
  async function saveLinks(entries){
    const text=JSON.stringify(entries)
    if(Buffer.byteLength(text)>4*limit)throw Error('关联会话数量达到上限')
    await atomic(path.join(root,'links.json'),text)
  }
  async function location(session,create=false,entries=null) {
    entries=entries||await links()
    const owner=ownerOf(session,entries)
    const sub=path.join(root,owner)
    if(await folder(root,create)){
      const exists=await folder(sub)
      if(!exists&&entries.byOwner.has(owner))throw Error('关联笔记目录不存在，请从备份恢复')
      if(create&&!exists)await folder(sub,true)
    }
    return {sub,owner,entries}
  }
  async function checkShadow(session,owner,entries){
    const own=key(session)
    if(own===owner||entries.byOwner.has(own))return
    const old=path.join(root,own)
    if(await folder(old) && (await read(path.join(old,'note.md'))).length)
      throw Error('检测到该会话还有一份独立笔记，请先备份并整理旧版本写入的内容')
  }
  async function locked(work) {
    const previous=locks.get(root)||Promise.resolve()
    const current=previous.catch(()=>{}).then(async()=>{
      await folder(root,true)
      const lock=path.join(root,'.links-editing')
      for(let attempt=0;;attempt++){
        try{await fs.mkdir(lock);break}
        catch(e){
          if(e.code!=='EEXIST')throw e
          const info=await inspect(lock,true)
          if(info&&Date.now()-info.mtimeMs>=60000){await fs.rmdir(lock).catch(absent);continue}
          if(attempt>=120)throw Error('另一窗口正在写入笔记，请稍后重试')
          await require('node:timers/promises').setTimeout(25)
        }
      }
      const heartbeat=setInterval(()=>fs.utimes(lock,new Date(),new Date()).catch(()=>{}),10000)
      try{return await work()}
      finally{clearInterval(heartbeat);await fs.rmdir(lock)}
    })
    locks.set(root,current)
    try{return await current}finally{if(locks.get(root)===current)locks.delete(root)}
  }
  function changed(sessions,revision){
    for(const {provider,id} of sessions)emit('notes-changed',{provider,id,revision})
  }
  async function copyAssets(from,to){
    const source=path.join(from,'assets'),target=path.join(to,'assets')
    if(!await folder(source))return
    const names=await fs.readdir(source)
    if(!names.length)return
    await folder(target,true)
    for(const name of names){
      const match=/^([a-f0-9]{64})\.(png|jpeg|webp)$/.exec(name)
      if(!match)throw Error('附件无法校验，请检查原笔记附件目录')
      const file=path.join(source,name),stat=await inspect(file)
      if(!stat||stat.size>8*limit)throw Error('附件无法校验，请检查原笔记附件目录')
      const bytes=await fs.readFile(file)
      if(hash(bytes)!==match[1]||!validImage(bytes,match[2]))throw Error('附件无法校验，请检查原笔记附件目录')
      const destination=path.join(target,name)
      const existingStat=await inspect(destination)
      if(existingStat){
        if(existingStat.size>8*limit)throw Error('目标笔记的附件校验失败')
        const existing=await fs.readFile(destination)
        if(hash(existing)!==match[1])throw Error('目标笔记的附件校验失败')
      }else await atomic(destination,bytes)
    }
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
    const entries=await links()
    const keys=(await fs.readdir(root)).filter(k=>/^[a-f0-9]{64}$/.test(k))
    const seen=new Set(keys)
    for(const k of cache.keys())if(!seen.has(k))cache.delete(k)
    for(const k of keys){
      if(entries.byId.has(k)&&!entries.byOwner.has(k)){
        try{
          const old=path.join(root,k)
          if(await folder(old)&&(await read(path.join(old,'note.md'))).length)rows.push({error:'检测到已关联会话还有独立笔记，请先备份并整理旧版本写入的内容'})
        }catch{rows.push({error:'有笔记无法读取，请检查笔记文件及其目录。'})}
        continue
      }
      const sub=path.join(root,k)
      try{
        if(!await folder(sub))continue
        const stat=await inspect(path.join(sub,'note.md'))
        if(!stat?.size&&!entries.byOwner.has(k))continue
        const info=await inspect(path.join(sub,'session.json'))
        const stamp=[stat?.mtimeMs,stat?.ctimeMs,stat?.size,info?.mtimeMs].join(':')
        if(cache.get(k)?.stamp!==stamp){
          const {body,meta,revision,items}=await load(sub)
          if(key(meta)!==k&&entries.byId.get(key(meta))?.owner!==k)continue
          const {provider,id,title,workspace}=meta
          cache.set(k,{stamp,body,row:{provider,id,title,workspace,revision,items,updated:stat?.mtimeMs||info?.mtimeMs||0,noteId:k}})
        }
        const entry=cache.get(k)
        const sessions=members(k,entry.row,entries)
        if(!entry.body.trim()&&sessions.length<2)continue
        const text=[entry.body,...sessions.flatMap(s=>[s.title,s.workspace])].join('\n').toLowerCase()
        if(text.includes(term)) rows.push({...entry.row,sessions})
      }catch{rows.push({error:'有笔记无法读取，请检查笔记文件及其目录。'})}
    }
    return rows.sort((a,b)=>b.updated-a.updated)
  }
  async function perform(action,session={},data={}) {
    if(action==='list')return list(data?.query)
    const {sub,owner,entries}=await location(session,['save','image','link'].includes(action))
    await checkShadow(session,owner,entries)
    if(data?.noteId && data.noteId!==owner)throw Error('笔记关联已变化，请保留草稿并重新加载')
    if(action==='link'||action==='unlink'){
      const other=identity(data.other||{})
      const otherKey=key(other)
      const note=await load(sub)
      if(data.revision!==note.revision)throw Error('笔记已变化，请重新加载')
      const original=note.meta.provider?note.meta:identity(session)
      const before=members(owner,original,entries)
      if(action==='unlink'){
        if(before.length<2||!before.some(entry=>key(entry)===otherKey))throw Error('会话关联已变化，请重新加载')
        const next=entries.filter(entry=>key(entry)!==otherKey)
        const detached=hash(randomUUID()),detachedSub=path.join(root,detached)
        await folder(detachedSub,true)
        await atomic(path.join(detachedSub,'session.json'),JSON.stringify(other))
        next.push({...other,owner:detached})
        await saveLinks(next)
        changed(before,note.revision)
        return
      }
      const target=await location(other,true,entries)
      if(target.owner===owner)return
      const otherNote=await load(target.sub)
      const otherOriginal=otherNote.meta.provider?otherNote.meta:other
      const targetMembers=members(target.owner,otherOriginal,entries)
      const currentHas=!!note.body.length, targetHas=!!otherNote.body.length
      if(currentHas&&targetHas)throw Error('两个会话都有独立笔记，请先把内容整理到一份并清空另一份；旧版摘录请从原会话重新摘录')
      const keep=targetHas?target.owner:owner
      const keptMeta=targetHas?otherOriginal:original
      const keptSub=targetHas?target.sub:sub
      const moved=targetHas?before:targetMembers
      await copyAssets(targetHas?sub:target.sub,keptSub)
      if(!await inspect(path.join(keptSub,'session.json')))await atomic(path.join(keptSub,'session.json'),JSON.stringify(keptMeta))
      const movedKeys=new Set(moved.map(key))
      const next=entries.filter(entry=>!movedKeys.has(key(entry)))
      for(const member of moved)if(key(member)!==keep)next.push({...identity(member),owner:keep})
      await saveLinks(next)
      changed([...before,...targetMembers],targetHas?otherNote.revision:note.revision)
      return
    }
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
    if(action==='get'||action==='reminder'||action==='summary'){
      const note=await load(sub)
      if(action==='get'){
        const original=note.meta.provider?note.meta:identity(session)
        return {...note,noteId:owner,sessions:members(owner,original,entries)}
      }
      const {isPending}=await import('./note-markdown.mjs')
      if(action==='summary')return {hasNote:!!note.body.trim(),todoCount:note.items.filter(isPending).length}
      if(!note.body.trim())return null
      if(note.items.length){
        const count=note.items.filter(isPending).length
        return count?{count}:null
      }
      return note.reviewed||note.meta.announced===note.revision?null:
        {count:0,revision:note.revision,...(data.includeOwner===true && {noteId:owner})}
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
        const result=toggleTask(body,item.pos,autoSort(),data.state)
        if(!result)throw Error('待办已变化，请刷新')
        body=result.body
      }
      if(action==='save')body=data.body
      if(typeof body!=='string'||Buffer.byteLength(body)>limit)throw Error('单篇笔记不能超过 1 MB')
      const original=note.meta.provider?(key(note.meta)===key(session)?{...note.meta,title:session.title||note.meta.title,workspace:session.workspace||note.meta.workspace}:note.meta):session
      const meta={...identity(original),
        announced:note.meta.announced,
        reviewed:action==='review'?note.revision:note.meta.reviewed}
      const file=path.join(sub,'note.md')
      if(hash(await read(file))!==note.revision)throw Error('文件已变化，请重新加载')
      await atomic(path.join(sub,'session.json'),JSON.stringify(meta))
      if(body!==note.body)await atomic(file,body,note.revision)
      cache.delete(owner)
      const result=await load(sub)
      const sessions=members(owner,meta,entries)
      changed(sessions,result.revision)
      return {...result,noteId:owner,sessions}
    } finally { await fs.rmdir(lock) }
  }
  function call(action,session={},data={}) {
    return ['save','toggle','review','announced','image','link','unlink'].includes(action)
      ? locked(()=>perform(action,session,data)) : perform(action,session,data)
  }
  return call
}
