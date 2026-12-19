const test=require('node:test')
const assert=require('node:assert/strict')
const {sideTree,projectGroups,selectedRoot,workspaceKey}=require('../src/session-tree.ts')
const row=(id,parentId,provider='codex')=>({id,parentId,provider,key:provider+':'+id,workspace:'D:/Demo',updatedAt:0})
test('groups by provider, pins and normalizes drive letters',()=>{
 const a=row('a'), b=row('b','a','claude'), c={...row('c'),pin:0}
 const groups=projectGroups([], [a,b,c],true)
 assert.deepEqual(groups.map(x=>x.id),['pinned','codex:directory:d:/demo','claude:directory:d:/demo'])
 assert.equal(workspaceKey('D:/Demo/'),'d:/demo')
 assert.deepEqual(sideTree([a,b]).roots,[a,b])
})
test('branching, missing parents, and cyclic ancestors stay visible',()=>{
 const rows=[row('child','a'),row('a','b'),row('b','a'),row('x','missing'),row('y','x')]
 assert.deepEqual(sideTree(rows).roots,rows.slice(0,4))
 assert.equal(selectedRoot(rows[0],rows),'codex:child')
 assert.equal(selectedRoot(rows[4],rows),'codex:x')
})
test('deep thread chains do not recurse or build a path per ancestor',()=>{
 const rows=Array.from({length:12000},(_,i)=>row(String(i),i?String(i-1):undefined)).reverse()
 const tree=sideTree(rows)
 assert.deepEqual(tree.roots,[rows.at(-1)])
 assert.equal(tree.children.size,11999)
})
