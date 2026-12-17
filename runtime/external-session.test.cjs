const test=require('node:test'),assert=require('node:assert/strict')
const {parseExternalSession}=require('./external-session.cjs')
test('accepts only a supported agent and bounded session id',()=>{
 assert.deepEqual(parseExternalSession(['app','--open-session','codex','abc-123']),{agent:'codex',id:'abc-123'})
 assert.deepEqual(parseExternalSession(['app','--open-session','--allow-file-access-from-files','antigravity','abc-123']),{agent:'antigravity',id:'abc-123'})
 for(const argv of [[],['--open-session','codex','../private'],['--open-session','bad','abc'],['--open-session','codex','x','--open-session','claude','y'],['--open-session','codex','x'.repeat(129)]])assert.equal(parseExternalSession(argv),null)
})
