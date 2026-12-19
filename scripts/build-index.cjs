const {execFileSync}=require('node:child_process')
const fs=require('node:fs')
const path=require('node:path')
const cwd=path.resolve(__dirname,'../native/line-index')
execFileSync('cargo',['build','--release','--locked','--target','wasm32-unknown-unknown','--target-dir','target'],
 {cwd,stdio:'inherit',env:{...process.env,RUSTFLAGS:[process.env.RUSTFLAGS,'-C target-feature=+simd128'].filter(Boolean).join(' ')}})
const wasm=fs.readFileSync(path.join(cwd,'target/wasm32-unknown-unknown/release/harness_line_index.wasm'))
if(WebAssembly.Module.imports(new WebAssembly.Module(wasm)).length)throw Error('Unexpected WASM imports')
fs.writeFileSync(path.join(__dirname,'../electron/line-index.wasm'),wasm)
