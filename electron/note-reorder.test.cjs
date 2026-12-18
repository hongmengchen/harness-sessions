const test=require('node:test')
const assert=require('node:assert/strict')

async function move(body,source,target,side){
  const {moveTask}=await import('./note-markdown.mjs')
  return moveTask(body,body.indexOf(source),body.indexOf(target),side)
}

test('reorders only the selected Markdown tasks and preserves CRLF and completion',async()=>{
  const body='## 待办\r\n- [ ] 甲 🐉\r\n- 普通条目\r\n- [x] 乙\r\n- [ ] 丙\r\n'
  const result=await move(body,'[ ] 甲','[x] 乙','after')
  assert.equal(result.body,'## 待办\r\n- 普通条目\r\n- [x] 乙\r\n- [ ] 甲 🐉\r\n- [ ] 丙\r\n')
  assert.equal(result.body.slice(result.marker,result.marker+3),'[ ]')
  const {checklist}=await import('./note-markdown.mjs')
  assert.deepEqual(checklist(result.body).map(item=>item.done),[true,false,false])
})

test('copies the selected task and its subtree without truncating or including siblings',async()=>{
  const {taskContent}=await import('./note-markdown.mjs')
  const long='很长'.repeat(180)
  const body='> - [ ] 引用\r\n\r\n```md\r\n- [ ] 示例\r\n```\r\n\r\n- [ ] 父任务 '+long+'\r\n\r\n  详细说明 **重点**\r\n\r\n  - [ ] 子甲\r\n  - [x] 子乙\r\n\r\n- [x] 另一项\r\n'
  assert.equal(taskContent(body,body.indexOf('[ ] 父任务')),'父任务 '+long+'\r\n\r\n  详细说明 **重点**\r\n\r\n  - [ ] 子甲\r\n  - [x] 子乙')
  assert.equal(taskContent(body,body.indexOf('[ ] 子甲')),'子甲')
  assert.equal(taskContent(body,body.indexOf('[x] 另一项')),'另一项')
  assert.equal(taskContent(body,body.indexOf('[ ] 引用')),null)
  assert.equal(taskContent(body,body.indexOf('[ ] 示例')),null)
  assert.equal(taskContent(body,99999),null)
  const inline='- - [ ] 内层任务\n  - [ ] 另一子项\n'
  assert.equal(taskContent(inline,inline.indexOf('[ ] 内层任务')),'内层任务')
})

test('moves a parent as a whole and refuses moves between lists or levels',async()=>{
  const body='## 一\n- [ ] 父任务\n\n  说明和图片 ![图](assets/a.png)\n\n  - [ ] 子甲\n  - [x] 子乙\n\n- [x] 另一项\n\n## 二\n- [ ] 其他甲\n- [ ] 其他乙\n'
  const result=await move(body,'[ ] 父任务','[x] 另一项','after')
  assert.equal(result.body,'## 一\n- [x] 另一项\n\n- [ ] 父任务\n\n  说明和图片 ![图](assets/a.png)\n\n  - [ ] 子甲\n  - [x] 子乙\n\n## 二\n- [ ] 其他甲\n- [ ] 其他乙\n')
  const child=await move(body,'[ ] 子甲','[x] 子乙','after')
  assert.match(child.body,/- \[x\] 子乙\n  - \[ \] 子甲/)
  assert.equal(await move(body,'[ ] 父任务','[ ] 子甲','after'),null)
  assert.equal(await move(body,'[ ] 父任务','[ ] 其他甲','after'),null)
})

test('preserves numbering and multiline structure across digit widths',async()=>{
  const body='9. [ ] 先做\n\n   说明\n\n10. [x] 已完成\n'
  const result=await move(body,'[ ] 先做','[x] 已完成','after')
  assert.equal(result.body,'9. [x] 已完成\n\n10. [ ] 先做\n\n    说明\n')
})

test('ignores examples and leaves unchanged or ambiguous moves alone',async()=>{
  const body='> - [ ] 引用甲\n> - [ ] 引用乙\n\n```md\n- [ ] 示例甲\n- [ ] 示例乙\n```\n\n- [ ] 真实甲\n- [ ] 真实乙\n'
  const {taskGroups,moveTask}=await import('./note-markdown.mjs')
  assert.equal(taskGroups(body).length,1)
  assert.equal(await move(body,'[ ] 引用甲','[ ] 引用乙','after'),null)
  assert.equal(await move(body,'[ ] 真实甲','[ ] 真实乙','before'),null)
  assert.equal(moveTask(body,body.indexOf('[ ] 真实甲'),999,'after'),null)
  assert.equal(taskGroups('- - [ ] 行内甲\n  - [ ] 行内乙\n').length,0)
})

test('checking and unchecking stably sorts a continuous block and preserves subtrees',async()=>{
  const {toggleTask}=await import('./note-markdown.mjs')
  const body='## 一\r\n- [ ] 父任务 🐉\r\n\r\n  说明 ![图](assets/a.png)\r\n\r\n  - [ ] 子甲\r\n  - [x] 子乙\r\n- [ ] 另一项\r\n- 普通条目\r\n- [x] 已完成\r\n\r\n## 二\r\n- [ ] 其他甲\r\n- [x] 其他乙\r\n'
  const completed=toggleTask(body,body.indexOf('[ ] 父任务')+1)
  assert.equal(completed.body,'## 一\r\n- [ ] 另一项\r\n- [x] 父任务 🐉\r\n\r\n  说明 ![图](assets/a.png)\r\n\r\n  - [ ] 子甲\r\n  - [x] 子乙\r\n- 普通条目\r\n- [x] 已完成\r\n\r\n## 二\r\n- [ ] 其他甲\r\n- [x] 其他乙\r\n')
  assert.equal(completed.body.slice(completed.marker,completed.marker+3),'[x]')
  assert.equal(completed.unsorted,body.replace('[ ] 父任务','[x] 父任务'))
  const restored=toggleTask(completed.body,completed.marker+1)
  assert.equal(restored.body,'## 一\r\n- [ ] 另一项\r\n- [ ] 父任务 🐉\r\n\r\n  说明 ![图](assets/a.png)\r\n\r\n  - [ ] 子甲\r\n  - [x] 子乙\r\n- 普通条目\r\n- [x] 已完成\r\n\r\n## 二\r\n- [ ] 其他甲\r\n- [x] 其他乙\r\n')
  const child=toggleTask(body,body.indexOf('[ ] 子甲')+1)
  assert.match(child.body,/- \[x\] 子甲\r\n  - \[x\] 子乙/)
  assert.match(child.body,/^- \[ \] 父任务/m)
})

test('automatic sorting preserves numbered list structure and can be disabled',async()=>{
  const {toggleTask}=await import('./note-markdown.mjs')
  const body='9. [ ] 先做\n\n   说明\n10. [ ] 后做\n'
  const pos=body.indexOf('[ ] 先做')+1
  assert.equal(toggleTask(body,pos).body,'9. [ ] 后做\n10. [x] 先做\n\n    说明\n')
  assert.equal(toggleTask(body,pos,false).body,body.replace('[ ] 先做','[x] 先做'))
  assert.equal(toggleTask(body,0),null)
})

test('blank lines and ordinary list items isolate automatic sorting',async()=>{
  const {toggleTask}=await import('./note-markdown.mjs')
  const body='- [ ] 甲\n- [ ] 乙\n- 普通条目\n- [ ] 丙\n- [x] 丁\n\n- [ ] 戊\n- [x] 己\n'
  const result=toggleTask(body,body.indexOf('[ ] 甲')+1)
  assert.equal(result.body,'- [ ] 乙\n- [x] 甲\n- 普通条目\n- [ ] 丙\n- [x] 丁\n\n- [ ] 戊\n- [x] 己\n')
  const second=toggleTask(body,body.indexOf('[x] 丁')+1)
  assert.equal(second.body,body.replace('[x] 丁','[ ] 丁'))
})

test('per-block settings override the global preference without changing other blocks',async()=>{
  const {toggleTask,setBlockSort,taskBlocks,checklist}=await import('./note-markdown.mjs')
  const body='- [ ] 甲\n- [ ] 乙\n\n- [ ] 丙\n- [ ] 丁\n'
  const off=setBlockSort(body,body.indexOf('[ ] 甲'),'off')
  assert.ok(off)
  assert.deepEqual(taskBlocks(off.body).map(b=>b.mode),['off','inherit'])
  const first=toggleTask(off.body,off.body.indexOf('[ ] 甲')+1,true)
  assert.match(first.body,/\[x\] 甲\n- \[ \] 乙/)
  const second=toggleTask(off.body,off.body.indexOf('[ ] 丙')+1,true)
  assert.match(second.body,/\[ \] 丁\n- \[x\] 丙/)
  const on=setBlockSort(off.body,off.body.indexOf('[ ] 丙'),'on')
  assert.deepEqual(taskBlocks(on.body).map(b=>b.mode),['off','on'])
  assert.match(toggleTask(on.body,on.body.indexOf('[ ] 丙')+1,false).body,/\[ \] 丁\n- \[x\] 丙/)
  assert.deepEqual(checklist(on.body).map(x=>x.label),['甲','乙','丙','丁'])
  const inherit=setBlockSort(on.body,on.body.indexOf('[ ] 甲'),'inherit')
  assert.deepEqual(taskBlocks(inherit.body).map(b=>b.mode),['inherit','on'])
})

test('block settings preserve nested task hierarchy and remain portable Markdown',async()=>{
  const {setBlockSort,taskBlocks}=await import('./note-markdown.mjs')
  const body='- [ ] 父项\r\n  - [ ] 子甲\r\n  - [ ] 子乙\r\n- [x] 其他父项\r\n'
  const changed=setBlockSort(body,body.indexOf('[ ] 子甲'),'off')
  assert.ok(changed)
  assert.match(changed.body,/  <!-- harness-sessions:task-sort=off -->\r\n  - \[ \] 子甲/)
  assert.equal(taskBlocks(changed.body).find(b=>b.rows.some(r=>r.label==='子甲')).mode,'off')
  const restored=setBlockSort(changed.body,changed.body.indexOf('[ ] 子甲'),'inherit')
  assert.equal(restored.body,body)
})

test('sorting a nested task moves it only among siblings',async()=>{
  const {toggleTask}=await import('./note-markdown.mjs')
  const body='- [ ] 父项\n  - [ ] 子甲\n  - [ ] 子乙\n- [x] 其他父项\n'
  const result=toggleTask(body,body.indexOf('[ ] 子甲')+1)
  assert.equal(result.body,'- [ ] 父项\n  - [ ] 子乙\n  - [x] 子甲\n- [x] 其他父项\n')
})

test('checkbox examples and ambiguous list structures are never reordered',async()=>{
  const {toggleTask}=await import('./note-markdown.mjs')
  const body='> - [ ] 引用\n\n```md\n- [ ] 示例\n```\n\n- - [ ] 行内甲\n  - [ ] 行内乙\n'
  assert.equal(toggleTask(body,body.indexOf('[ ] 引用')+1),null)
  assert.equal(toggleTask(body,body.indexOf('[ ] 示例')+1),null)
  const item=toggleTask(body,body.indexOf('[ ] 行内甲')+1)
  assert.equal(item.body,body.replace('[ ] 行内甲','[x] 行内甲'))
})
