const test=require('node:test'),assert=require('node:assert/strict')
const {query,rows}=require('../cli.cjs')
test('project filtered search, detail and pagination share history calls',async()=>{
 const rec=i=>({workspace:process.cwd(),id:'s'+i,title:'demo '+i,updatedAt:9-i})
 const call=async(name,...args)=>{
  if(name==='harness-list')return {providers:[{status:'ready',id:'codex',sessions:[rec(1)],cursor:'next'}]}
  if(name==='harness-more'){assert.equal(args[1],'next');return {sessions:[rec(2)]}}
  if(name==='harness-read'){assert.deepEqual(args,['codex','s2',null,true,'latest']);return {messages:[{text:'done'}]}}
  throw Error(name)
 }
 const o={project:process.cwd(),agent:'codex',limit:1,search:'demo',page:2}
 const data=await query(call,'list',o)
 assert.equal(data.sessions[0].id,'s2')
 const item=rows('list',data,o)[0]
 assert.equal((await query(call,item.next,{...item.opts,final:true})).messages[0].text,'done')
 await assert.rejects(query(call,'resume',{agent:'codex',id:'s1',json:true}))
})
