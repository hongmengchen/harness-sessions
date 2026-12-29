const test=require('node:test')
const assert=require('node:assert/strict')

test('note pinning filters pending tasks and selects the newest visible shared session',async()=>{
  const {pinnedNoteSessions}=await import('../src/note-pins.mts')
  const sessions=[
    {key:'codex:a',updatedAt:30}, {key:'claude:b',updatedAt:60},
    {key:'codex:c',updatedAt:40}, {key:'codex:d',updatedAt:50},
    {key:'codex:no-note',updatedAt:100}
  ]
  const notes=[
    {sessions:[{provider:'codex',id:'a'},{provider:'claude',id:'b'}],items:[{done:false}]},
    {provider:'codex',id:'c',items:[]},
    {provider:'codex',id:'d',items:[{done:true},{done:false,cancelled:true}]}
  ]
  const keys=(rows,settings)=>pinnedNoteSessions(rows,notes,settings).map(s=>s.key)
  assert.deepEqual(keys(sessions,{enabled:false}),[])
  assert.deepEqual(keys(sessions,{enabled:true}),['claude:b','codex:d','codex:c','codex:a'])
  assert.deepEqual(keys(sessions,{enabled:true,pendingOnly:true}),['claude:b','codex:a'])
  assert.deepEqual(keys(sessions,{enabled:true,onePerNote:true}),['claude:b','codex:d','codex:c'])
  assert.deepEqual(keys(sessions,{enabled:true,pendingOnly:true,onePerNote:true}),['claude:b'])
  assert.deepEqual(keys(sessions.filter(s=>s.key!=='claude:b'),{enabled:true,pendingOnly:true,onePerNote:true}),['codex:a'])
  assert.equal(sessions[0].key,'codex:a','sorting does not mutate the original list')
})
