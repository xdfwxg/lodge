import assert from 'node:assert/strict'
import test from 'node:test'
import { reworkPendingOf } from './rework-pending.js'

const rework = (seq, stage = 0) => ({ kind: 'rework', seq, meta: { stage } })
const evidence = (seq, stage = 0) => ({ kind: 'evidence', seq, meta: { stage } })

test('a rework with no result after it is still pending', () => {
  assert.equal(reworkPendingOf({ messages: [rework(10)], stageIndex: 0 }), true)
  assert.equal(reworkPendingOf({ messages: [rework(10), evidence(11)], stageIndex: 0 }), false)
  // 旧证据不能替新返工销账。
  assert.equal(reworkPendingOf({ messages: [evidence(9), rework(10)], stageIndex: 0 }), true)
  // 别的阶段的返工不算这一阶段的。
  assert.equal(reworkPendingOf({ messages: [rework(10, 1)], stageIndex: 0 }), false)
  // 没有返工就谈不上等待。
  assert.equal(reworkPendingOf({ messages: [evidence(9)], stageIndex: 0 }), false)
})
