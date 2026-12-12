import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeMessage } from './engine.js'

test('a fuse digest carries facts, and the reply is rendered by the product', () => {
  const event = normalizeMessage({
    kind: 'digest',
    digest: {
      turnId: 't1',
      reply: '',
      limit: {
        kind: 'memory',
        limitMb: 2048,
        measuredBytes: 3_221_225_472,
        processes: 41,
        groups: [{ name: 'node', count: 30, bytes: 1_610_612_736 }],
      },
    },
  }, 'Lodge')
  // 基座只交事实；房间里的句子来自 shared/limit-copy.js。
  assert.equal(event.turn.limit.kind, 'memory')
  assert.match(event.turn.reply, /内存上限（2048 MB）/)
  assert.match(event.turn.reply, /node ×30/)
})

test('a digest carries the model the engine actually reported', () => {
  const event = normalizeMessage({
    kind: 'digest',
    digest: { turnId: 't3', model: 'deepseek-chat', usage: { input: 1, output: 2 } },
  }, 'Lodge')
  assert.equal(event.turn.model, 'deepseek-chat')
  // 没报就不写，不拿房间里的声明冒充实际。
  const bare = normalizeMessage({ kind: 'digest', digest: { turnId: 't4' } }, 'Lodge')
  assert.equal('model' in bare.turn, false)
})

test('a digest carries whether the engine reported usage at all', () => {
  const stopped = normalizeMessage({
    kind: 'digest',
    digest: { turnId: 't5', usage: { input: 0, output: 0 }, usageReported: false, stopReason: 'incomplete' },
  }, 'Lodge')
  assert.equal(stopped.turn.usageReported, false)
  assert.equal(stopped.turn.stopReason, 'incomplete')
  // 没带这个字段的老回合保持原样，账本按旧行为读。
  const legacy = normalizeMessage({ kind: 'digest', digest: { turnId: 't6' } }, 'Lodge')
  assert.equal('usageReported' in legacy.turn, false)
})

test('a digest carries whether the turn resumed and why', () => {
  const event = normalizeMessage({
    kind: 'digest',
    digest: {
      turnId: 't2',
      session: { resumed: false, reason: 'scope-changed' },
    },
  }, 'Lodge')
  assert.deepEqual(event.turn.session, { resumed: false, reason: 'scope-changed' })
})
