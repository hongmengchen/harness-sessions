import test from 'node:test'
import assert from 'node:assert/strict'
import { computeToolbarPosition, convertSelectionToTodos, selectionLineRange } from './note-selection-todo.mts'

test('selection conversion preserves cancelled items and can unwrap all three states', () => {
  const doc = '1. [-] 过时了\n- [x] 已处理\n新需求'
  const mixed = convertSelectionToTodos(doc, 0, doc.length)
  assert.equal(mixed.insert, '1. [-] 过时了\n- [x] 已处理\n- [ ] 新需求')
  assert.equal(convertSelectionToTodos(mixed.insert, 0, mixed.insert.length).insert, '过时了\n已处理\n新需求')
})

test('converts plain, indented and list lines to todos', () => {
  const doc = '待确认方案\n  缩进行\n- 已有列表项\n1. 有序项\n'
  const res = convertSelectionToTodos(doc, 0, doc.length)
  assert.equal(res.mode, 'todo')
  assert.equal(res.count, 4)
  assert.equal(
    res.insert,
    '- [ ] 待确认方案\n  - [ ] 缩进行\n- [ ] 已有列表项\n- [ ] 有序项'
  )
  // Trailing newline must not extend conversion to the trailing blank line.
  assert.equal(res.to, doc.length - 1)
})

test('preserves existing task lines when selection is mixed', () => {
  const doc = '- [x] 已完成\n普通文字\n'
  const res = convertSelectionToTodos(doc, 0, doc.length)
  assert.equal(res.mode, 'todo')
  assert.equal(res.count, 1)
  assert.equal(res.insert, '- [x] 已完成\n- [ ] 普通文字')
})

test('unwraps when every non-empty selected line is already a task', () => {
  const doc = '- [ ] 第一项\n  - [x] 第二项'
  const res = convertSelectionToTodos(doc, 0, doc.length)
  assert.equal(res.mode, 'unwrap')
  assert.equal(res.count, 2)
  assert.equal(res.insert, '第一项\n  第二项')
})

test('ignores empty or whitespace-only selections', () => {
  assert.equal(selectionLineRange('hello\n\nworld', 5, 5), null)
  assert.equal(selectionLineRange('hello\n   \nworld', 6, 9), null)
})

test('places toolbar above, flips below near top, and clamps horizontally', () => {
  const above = computeToolbarPosition({
    startRect: { left: 300, top: 200, bottom: 220, right: 420 },
    endRect: { left: 300, top: 200, bottom: 220, right: 420 },
    toolbarWidth: 160,
    toolbarHeight: 36,
    viewportWidth: 800,
    viewportHeight: 600,
  })
  assert.equal(above.placement, 'above')
  assert.equal(above.top, 200 - 36 - 8)
  assert.equal(above.left, 280)

  const flipped = computeToolbarPosition({
    startRect: { left: 10, top: 20, bottom: 40, right: 60 },
    endRect: { left: 10, top: 20, bottom: 40, right: 60 },
    toolbarWidth: 160,
    toolbarHeight: 36,
    viewportWidth: 800,
    viewportHeight: 600,
  })
  assert.equal(flipped.placement, 'below')
  assert.equal(flipped.top, 48)
  assert.equal(flipped.left, 16)

  const clampedRight = computeToolbarPosition({
    startRect: { left: 760, top: 300, bottom: 320, right: 795 },
    endRect: { left: 760, top: 300, bottom: 320, right: 795 },
    toolbarWidth: 160,
    toolbarHeight: 36,
    viewportWidth: 800,
    viewportHeight: 600,
  })
  assert.equal(clampedRight.left, 800 - 160 - 16)
})
