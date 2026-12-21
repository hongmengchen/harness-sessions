const test = require('node:test')
const assert = require('node:assert/strict')

test('normalizes notebook list responses from old and v2 hosts', async () => {
  const { notebookRows, notebookError } = await import('../src/notebook-data.mjs')
  const row = { provider: 'codex', id: 'one' }
  assert.deepEqual(notebookRows([row]), [row])
  assert.deepEqual(notebookRows({ rows: [row] }), [row])
  assert.deepEqual(notebookRows({ items: [row] }), [row])
  assert.deepEqual(notebookRows({ data: [row] }), [row])
  assert.deepEqual(notebookRows({ value: [row] }), [row])
  assert.deepEqual(notebookRows({ result: [row] }), [row])
  assert.deepEqual(notebookRows({ rows: 'not-an-array' }), [])
  assert.equal(notebookError([{ error: '读取失败' }]), '读取失败')
  assert.equal(notebookError({ error: '迁移未完成' }), '迁移未完成')
  assert.equal(notebookError({ value: { error: '服务未就绪' } }), '服务未就绪')
})
