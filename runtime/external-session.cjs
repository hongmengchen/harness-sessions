function parseExternalSession(argv) {
  // Electron may insert this Chromium switch between our arguments on Windows
  // when forwarding a second-instance command line.
  argv=argv.filter(arg=>arg!=='--allow-file-access-from-files')
  const index=argv.indexOf('--open-session')
  if(index<0 || argv.lastIndexOf('--open-session')!==index)return null
  const agent=argv[index+1],id=argv[index+2]
  if(!['codex','claude','antigravity'].includes(agent) || !/^[a-zA-Z0-9_-]{1,128}$/.test(id||''))return null
  return {agent,id}
}
module.exports={parseExternalSession}
