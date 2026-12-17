const fs = require('node:fs')
const path = require('node:path')
const zip = require('adm-zip')
const manifest = require('../plugin.json')

async function build(){
  const {id,version}=manifest
  if(version!==require('../package.json').version) throw Error('Version mismatch')
  const root=path.resolve('bundled',id)
  fs.rmSync(root,{recursive:true,force:true})
  for(const file of ['plugin.json','cli.cjs',id+'.cmd','runtime/terminal.cjs','runtime/service.cjs','runtime/worker.cjs','dist','electron','assets/icon.png']){
    fs.cpSync(file,path.join(root,file),{recursive:true,filter:file=>!file.endsWith('.test.cjs')})
  }
  if(id==='git-branch-manager') fs.copyFileSync('sync.ps1',path.join(root,'sync.ps1'))
  if(id==='harness-sessions'){
    // The editor is bundled into the plugin. Keep its dependency notices in
    // both the standalone application and the HD-distributed plugin archive.
    const notices=path.join(root,'third-party-licenses')
    fs.mkdirSync(notices,{recursive:true})
    const names=['@latentic/live-markdown-core','dompurify','style-mod','crelt','w3c-keyname']
    for(const scope of ['@codemirror','@lezer','@marijn']){
      for(const item of fs.readdirSync(path.join('node_modules',scope),{withFileTypes:true}))
        if(item.isDirectory())names.push(scope+'/'+item.name)
    }
    for(const name of names){
      const license=path.join('node_modules',name,'LICENSE')
      if(!fs.existsSync(license))throw Error('Missing third-party license: '+name)
      fs.copyFileSync(license,path.join(notices,name.replaceAll('/','--')+'.txt'))
    }
    await require('esbuild').build({ entryPoints:['electron/note-markdown.mjs'], bundle:true,
      platform:'node', format:'esm', target:'node24', outfile:path.join(root,'electron/note-markdown.mjs') })
    const sdk=path.join(root,'electron/sdk.mjs')
    await require('esbuild').build({
      entryPoints:['node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs'],
      bundle:true,platform:'node',format:'esm',target:'node24',outfile:sdk,
      banner:{js:"import {createRequire as makeRequire} from 'node:module';const require=makeRequire(import.meta.url);"}
    })
    fs.copyFileSync('node_modules/@anthropic-ai/claude-agent-sdk/LICENSE.md',path.join(root,'Claude-SDK-LICENSE.md'))
    const history=path.join(root,'electron/harness-history.cjs')
    fs.writeFileSync(history,fs.readFileSync(history,'utf8').replace('@anthropic-ai/claude-agent-sdk','./sdk.mjs'))
    await import(require('node:url').pathToFileURL(sdk))
  }
  const archive=new zip()
  archive.addLocalFolder(root)
  archive.writeZip(id+'-plugin.zip')
}
build().catch(e=>{console.error(e);process.exitCode=1})
