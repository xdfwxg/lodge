import assert from 'node:assert/strict'
import test from 'node:test'
import { controlHostsOf, engineFitReason, engineFitsRoom } from './engine-fit.js'

const codex = { id: 'codex', name: 'Codex CLI', capabilities: { controlHosts: ['ChatGPT.com', 'ab.chatgpt.com'] } }
const pi = { id: 'pi', name: 'Pi', capabilities: {} }
const model = { network: 'model' }
const proxy = { network: 'proxy' }

test('an engine declares the hosts it needs to start', () => {
  assert.deepEqual(controlHostsOf(codex), ['chatgpt.com', 'ab.chatgpt.com'])
  assert.deepEqual(controlHostsOf(pi), [])
  assert.deepEqual(controlHostsOf(null), [])
})

test('a model-only room only takes engines without their own control plane', () => {
  assert.equal(engineFitsRoom(pi, model), true)
  assert.equal(engineFitsRoom(codex, model), false)
  assert.match(engineFitReason(codex, model), /只连模型.*chatgpt\.com/)
  // 标准房间放行控制面：工作是工作，引擎启动是引擎自己的事。
  assert.equal(engineFitsRoom(codex, proxy), true)
})

test('a verifier never gets an engine that needs its own control plane', () => {
  assert.equal(engineFitsRoom(pi, proxy, { role: 'verifier' }), true)
  assert.equal(engineFitsRoom(codex, proxy, { role: 'verifier' }), false)
  assert.match(engineFitReason(codex, proxy, { role: 'verifier' }), /验收员只连模型/)
})
