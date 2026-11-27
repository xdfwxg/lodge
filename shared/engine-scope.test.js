import assert from 'node:assert/strict'
import test from 'node:test'
import { scopeOf, scopeRefusal } from './engine-scope.js'

test('an engine that can carry a role surface exactly never refuses', () => {
  assert.equal(scopeOf('pi'), 'exact')
  assert.equal(scopeOf('fake'), 'exact')
  assert.equal(scopeRefusal({ engine: 'pi', permissions: { read: true, exec: true, write: true } }), '')
})

test('an engine with no tools is refused the roles that need hands', () => {
  assert.equal(scopeOf('claude'), 'off')
  assert.match(scopeRefusal({ engine: 'claude', permissions: { exec: true } }), /还不能改文件、跑命令/)
  assert.equal(scopeRefusal({ engine: 'claude', permissions: { read: true } }), '')
})

test('a coarse engine refuses the one shape it cannot express', () => {
  assert.equal(scopeOf('codex'), 'coarse')
  // 能执行、不能写：codex 的 shell 就是写，表达不了，就拒绝，不悄悄放宽。
  assert.match(scopeRefusal({ engine: 'codex', permissions: { read: true, exec: true, write: false } }), /分不开/)
  assert.equal(scopeRefusal({ engine: 'codex', permissions: { read: true, write: true, exec: true } }), '')
  assert.equal(scopeRefusal({ engine: 'codex', permissions: { read: true } }), '')
})

test('an unknown engine has not declared anything, so it is refused hands too', () => {
  assert.equal(scopeOf('mystery'), 'unknown')
  assert.match(scopeRefusal({ engine: 'mystery', permissions: { exec: true } }), /没有声明工具面/)
})
