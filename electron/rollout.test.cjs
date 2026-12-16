const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')
const {randomUUID}=require('node:crypto')
const {zstdCompressSync}=require('node:zlib')
const {resolveRollout}=require('./codex-history.cjs')

test('rollouts bind logical paths to a single, intact physical transcript',async t=>{
  const old=process.env.CODEX_HOME
  const home=process.env.CODEX_HOME=fs.mkdtempSync(path.join(os.tmpdir(),'rollouts-'))
  t.after(()=>{
    if(old===undefined)delete process.env.CODEX_HOME
    else process.env.CODEX_HOME=old
    fs.rmSync(home,{recursive:true,force:true})
  })
  const id=randomUUID(), name='rollout-test-'+id+'.jsonl'
  const raw=path.join(home,'sessions',name), zst=raw+'.zst'
  const data=JSON.stringify({type:'session_meta',payload:{id}})+'\n'
  const read=(file=raw,archived=false)=>resolveRollout({path:file,id},id,archived)
  fs.mkdirSync(path.dirname(raw))
  await assert.rejects(read(),/未找到/)
  fs.writeFileSync(raw,data)
  const plain=await read()
  fs.writeFileSync(zst,zstdCompressSync(data))
  await assert.rejects(read(),/两份/)
  fs.unlinkSync(raw)
  const packed=await read()
  assert.notEqual(plain,packed)
  assert.equal(await read(zst),packed)
  await assert.rejects(read(raw,true),/位置/)
  fs.writeFileSync(zst,zstdCompressSync(data+'{"type":"turn_context"}\n'))
  assert.notEqual(await read(),packed)
  const checksum=zstdCompressSync(data,{params:{[require('node:zlib').constants.ZSTD_c_checksumFlag]:1}})
  fs.writeFileSync(zst,checksum)
  await read()
  for(const bytes of [checksum.subarray(0,-1),Buffer.from('bad'),zstdCompressSync(data).subarray(0,-2),zstdCompressSync(data+'{')]){
    fs.writeFileSync(zst,bytes)
    await assert.rejects(read(),/损坏/)
  }
  fs.writeFileSync(zst,zstdCompressSync(data.replace(id,randomUUID())))
  await assert.rejects(read(),/身份/)
  fs.writeFileSync(zst,zstdCompressSync(data))
  const outside=path.join(home,name)
  fs.renameSync(zst,outside)
  await assert.rejects(read(outside),/位置/)
  fs.linkSync(outside,raw)
  await assert.rejects(read(),/身份/)
  fs.unlinkSync(raw)
  const link=path.join(home,'sessions','escape')
  fs.symlinkSync(fs.realpathSync(home),link,'junction')
  await assert.rejects(read(path.join(link,name)),/位置/)
  const archive=path.join(home,'archived_sessions',name)
  fs.mkdirSync(path.dirname(archive))
  fs.renameSync(outside,archive+'.zst')
  assert.equal((await read(archive,true)).length,64)
  await assert.rejects(read(archive),/位置/)
})
