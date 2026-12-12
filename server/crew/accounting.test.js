import assert from 'node:assert/strict'
import test from 'node:test'
import { turnAccountOf } from './accounting.js'

const member = { id: 'w1', body: { engine: 'claude', model: 'declared-model' } }

test('a turn records the engine, the model the engine reported, tokens and cost', () => {
  const account = turnAccountOf({
    member,
    turn: {
      model: 'actual-model',
      durationMs: 1200,
      usage: { input: 100, output: 40, costUsd: 0.0025 },
    },
  })
  assert.equal(account.engine, 'claude')
  assert.equal(account.vendor, 'claude')
  // 实际模型以引擎自报为准，不拿成员声明冒充。
  assert.equal(account.model, 'actual-model')
  assert.deepEqual(account.tokens, { input: 100, output: 40 })
  assert.equal(account.tokensStatus, 'reported')
  assert.equal(account.costMicroUsd, 2500)
  assert.equal(account.costStatus, 'reported')
  assert.equal(account.durationMs, 1200)
})

test('an unreported cost stays unknown and a declared model is not invented', () => {
  const account = turnAccountOf({
    member,
    turn: { usage: { input: 10, output: 2 } },
  })
  assert.equal('model' in account, false)
  assert.equal(account.costMicroUsd, null)
  assert.equal(account.costStatus, 'unknown')
  assert.deepEqual(account.tokens, { input: 10, output: 2 })
})

test('a turn without usage still records who ran it', () => {
  const account = turnAccountOf({ member, turn: {} })
  assert.equal(account.engine, 'claude')
  assert.equal(account.costStatus, 'unknown')
  assert.equal(account.tokensStatus, 'unknown')
  assert.deepEqual(account.tokens, { input: 0, output: 0 })
  assert.equal(account.durationMs, null)
})

test('a stopped turn the engine reported nothing for says unknown, not zero', () => {
  // 基座对没能报用量的回合一并写 usageReported:false；0/0 不能冒充“没用过模型”。
  const account = turnAccountOf({
    member,
    turn: { usage: { input: 0, output: 0 }, usageReported: false, durationMs: 564739 },
  })
  assert.equal(account.tokensStatus, 'unknown')
  assert.deepEqual(account.tokens, { input: 0, output: 0 })
  assert.equal(account.durationMs, 564739)
})
