const test=require('node:test')
const assert=require('node:assert/strict')
const {copyImage,pngBytes}=require('./image-clipboard.cjs')
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
function fixture(){
  let writes=0,items
  class Item{constructor(value){this.value=value}}
  const deps={clipboard:{write:async value=>{writes++;items=value}},ClipboardItem:Item,
    nativeImage:{createFromBuffer:()=>({isEmpty:()=>false,getSize:()=>({width:1,height:1})})}}
  return {deps,get writes(){return writes},get items(){return items}}
}
test('image clipboard sends only validated PNG bytes and propagates failure',async()=>{
  const f=fixture()
  await copyImage(png,f.deps)
  assert.equal(f.writes,1)
  assert.deepEqual(Object.keys(f.items[0].value),['image/png'])
  assert.deepEqual(Buffer.from(await f.items[0].value['image/png'].arrayBuffer()),Buffer.from(png,'base64'))
  f.deps.clipboard.write=async()=>{throw Error('clipboard unavailable')}
  await assert.rejects(copyImage(png,f.deps),/clipboard unavailable/)
})
test('image clipboard rejects malformed, oversized, non-PNG and undecodable images before writing',async()=>{
  const f=fixture()
  const huge=Buffer.from(png,'base64');huge.writeUInt32BE(20000,16)
  for(const value of [null,'','abcd','////','data:image/png;base64,'+png,png+'!',huge.toString('base64')]){
    await assert.rejects(copyImage(value,f.deps))
  }
  assert.equal(f.writes,0)
  f.deps.nativeImage.createFromBuffer=()=>({isEmpty:()=>true,getSize:()=>({width:1,height:1})})
  await assert.rejects(copyImage(png,f.deps),/解码/)
  assert.equal(f.writes,0)
  assert.equal(pngBytes(png).width,1)
})
test('image copy requires a compatible Desk host and uses the existing copy permission',()=>{
  const manifest=require('../plugin.json'),semver=require('semver')
  assert.ok(manifest.methods.includes('note-copy-image'))
  assert.ok(manifest.permissions.includes('copy'))
  assert.equal(semver.satisfies('1.11.0',manifest.engines.harnessDesk),false)
  assert.equal(semver.satisfies('1.12.0',manifest.engines.harnessDesk),true)
  assert.equal(semver.satisfies(require('../package.json').version,manifest.engines.harnessDesk),true)
})
