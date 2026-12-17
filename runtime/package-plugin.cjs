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
    const names=['@latentic/live-markdown-core','dompurify','style-mod','crelt','w3c-keyname','react']
    for(const scope of ['@codemirror','@lezer','@marijn']){
      for(const item of fs.readdirSync(path.join('node_modules',scope),{withFileTypes:true}))
        if(item.isDirectory())names.push(scope+'/'+item.name)
    }
    for(const name of names){
      const license=path.join('node_modules',name,'LICENSE')
      if(!fs.existsSync(license))throw Error('Missing third-party license: '+name)
      fs.copyFileSync(license,path.join(notices,name.replaceAll('/','--')+'.txt'))
    }
    const noteBuild=await require('esbuild').build({ entryPoints:['electron/note-markdown.mjs'], bundle:true,
      platform:'node', format:'esm', target:'node24', outfile:path.join(root,'electron/note-markdown.mjs'),metafile:true })
    // The parser is bundled into the plugin and the npm CLI. Include the
    // license of every package whose code actually enters that bundle.
    const packages=new Set()
    for(const input of Object.keys(noteBuild.metafile.inputs)){
      const file=path.resolve(input),marker=path.sep+'node_modules'+path.sep,index=file.lastIndexOf(marker)
      if(index<0)continue
      const prefix=file.slice(0,index+marker.length),parts=file.slice(index+marker.length).split(path.sep)
      const name=parts[0].startsWith('@')?parts.slice(0,2).join('/'):parts[0]
      packages.add(path.join(prefix,name))
    }
    if(!packages.size)throw Error('No bundled Markdown parser dependencies found')
    for(const dir of packages){
      const pkg=JSON.parse(fs.readFileSync(path.join(dir,'package.json'),'utf8'))
      const licenses=fs.readdirSync(dir).filter(name=>/^(license|licence|copying)([.-].*)?$/i.test(name))
      if(!licenses.length)throw Error('Missing Markdown parser license: '+pkg.name)
      for(const name of licenses){
        const target=['parser',pkg.name,pkg.version,name].join('--').replace(/[^a-zA-Z0-9._-]/g,'_')+'.txt'
        fs.copyFileSync(path.join(dir,name),path.join(notices,target))
      }
    }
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
