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
