const {lineOffsets}=require('../electron/harness-pagination.cjs')
const assert=require('node:assert/strict')
const fs=require('node:fs')
assert(fs.existsSync(require('node:path').join(__dirname,'../electron/line-index.wasm')), 'Run pnpm run build:index first')
function previous(buf) {
  const indexes=[]
  for(let i=buf.length-1;i>=0;i--)if(buf[i]===10)indexes.push(i)
  return indexes.reverse()
}
for(const width of [96,512,4096,65536]){
  const buf=Buffer.alloc(65536,'x'.repeat(width-1)+'\n')
  const baseline=previous(buf)
  const times={}
  for(const [name,fn] of Object.entries({previous,buffer:b=>lineOffsets(b,false),auto:lineOffsets})){
    assert.deepEqual([...fn(buf)],baseline)
    const sample=[]
    for(let i=0;i<6;i++){
      const start=performance.now()
      let count=0
      for(let j=0;j<512;j++)count+=fn(buf).length
      assert.equal(count,baseline.length*512)
      if(i)sample.push(performance.now()-start)
    }
    times[name]=sample.sort((a,b)=>a-b)[2].toFixed(2)
  }
  console.log(width,'bytes/line, 32 MiB, ms',times)
}
