import assert from 'node:assert/strict'
import test from 'node:test'
import { claimedByOther, isScopeTool, scopePathOf, scopeRequestOf } from './scope-request.js'

test('the scope request is recognised under every tool-name shape', () => {
  for (const name of ['request_scope', 'mcp__lodge_gate__request_scope', 'lodge_gate_request_scope', 'lodge_gate:request_scope']) {
    assert.equal(isScopeTool(name), true, name)
  }
  assert.equal(isScopeTool('submit_work'), false)
  assert.equal(isScopeTool('scope'), false)
})

test('a request carries one path and an optional reason', () => {
  const message = {
    kind: 'activity',
    tool: { name: 'mcp__lodge_gate__request_scope', input: '{"path":"test/check.test.js","why":"检查要用它"}' },
  }
  assert.deepEqual(scopeRequestOf(message), { path: 'test/check.test.js', why: '检查要用它' })
  // 被工具拒掉的调用不是申请。
  assert.equal(scopeRequestOf({ ...message, ok: false }), null)
  // 截断的预览也认得出来：申请只有两个字段。
  assert.deepEqual(
    scopeRequestOf({ kind: 'activity', tool: { name: 'request_scope', input: '{"path":"test/a.js","why":"很长的理由' } }),
    { path: 'test/a.js', why: '' },
  )
  assert.equal(scopeRequestOf({ kind: 'activity', tool: { name: 'request_scope', input: '{"path":""}' } }), null)
  assert.equal(scopeRequestOf({ kind: 'message', tool: { name: 'request_scope', input: '{"path":"a"}' } }), null)
})

test('a request only resolves to a path inside the work copy', () => {
  assert.equal(scopePathOf('test/a.js', '/repo'), 'test/a.js')
  assert.equal(scopePathOf('./test/a.js', '/repo'), 'test/a.js')
  assert.equal(scopePathOf('/repo/test/a.js', '/repo'), 'test/a.js')
  for (const bad of ['', '/etc/passwd', '../outside.js', 'test/../../outside.js', '/other/test/a.js']) {
    assert.equal(scopePathOf(bad, '/repo'), null, bad)
  }
})

test('a path another package claims is never granted', () => {
  const reserved = ['src/export.js', 'lodge-proof/1.json']
  assert.equal(claimedByOther('src/export.js', reserved), true)
  // 目录按前缀算。
  assert.equal(claimedByOther('src/export/part.js', ['src/export']), true)
  assert.equal(claimedByOther('src/exported.js', ['src/export']), false)
  assert.equal(claimedByOther('test/a.js', reserved), false)
})
