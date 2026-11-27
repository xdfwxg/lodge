import assert from 'node:assert/strict'
import test from 'node:test'
import { scopeOf, scopeRefusal } from './engine-scope.js'

const engine = (instanceId, scope) => ({ instanceId, capabilities: scope === undefined ? {} : { scope } })

test('the scope comes from the driver’s own capability report', () => {
  assert.equal(scopeOf(engine('pi', 'exact')), 'exact')
  assert.equal(scopeOf(engine('codex', 'coarse')), 'coarse')
  assert.equal(scopeOf(engine('claude', 'off')), 'off')
  assert.equal(scopeOf(engine('mystery')), 'unknown', 'no report means unknown')
  assert.equal(scopeOf(engine('mystery', 'clever')), 'unknown', 'an unlisted value is unknown too')
})

test('an engine that can carry a role surface exactly never refuses', () => {
  assert.equal(scopeRefusal({ instance: engine('pi', 'exact'), permissions: { read: true, exec: true, write: true } }), '')
})

test('an engine with no tools is refused the roles that need hands', () => {
  assert.match(scopeRefusal({ instance: engine('claude', 'off'), permissions: { exec: true } }), /还不能改文件、跑命令/)
  assert.equal(scopeRefusal({ instance: engine('claude', 'off'), permissions: { read: true } }), '')
})

test('a coarse engine refuses the one shape it cannot express', () => {
  assert.match(scopeRefusal({ instance: engine('codex', 'coarse'), permissions: { read: true, exec: true, write: false } }), /分不开/)
  assert.equal(scopeRefusal({ instance: engine('codex', 'coarse'), permissions: { read: true, write: true, exec: true } }), '')
  assert.equal(scopeRefusal({ instance: engine('codex', 'coarse'), permissions: { read: true } }), '')
})

test('an engine that reported nothing is refused hands too', () => {
  assert.match(scopeRefusal({ instance: engine('mystery'), permissions: { exec: true } }), /没有声明工具面/)
})
