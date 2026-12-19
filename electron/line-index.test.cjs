const test=require('node:test')
const assert=require('node:assert/strict')
const {lineOffsets}=require('./harness-pagination.cjs')
const fs=require('node:fs')
const wasm=require('node:path').join(__dirname,'line-index.wasm')
test('byte offsets match for full, partial, dense and UTF-8 blocks',()=>{
  if(fs.existsSync(wasm)){
    const module=new WebAssembly.Module(fs.readFileSync(wasm))
    assert.deepEqual(WebAssembly.Module.imports(module),[])
    assert.equal(new WebAssembly.Instance(module).exports.scan(65537),0)
  }
  for(const size of [0,1,4095,4096,65534,65535,65536]){
    for(const value of ['\n','界🐉\r\n','plain', '123456789012345\n']){
      const bytes=Buffer.alloc(size,value)
      assert.deepEqual([...lineOffsets(bytes)],lineOffsets(bytes,false))
    }
  }
})
