import assert from 'node:assert/strict'
import test from 'node:test'
import { SLOW_STAGE_MS, STAGE_BUDGET_MS, slowStageOf, slowStageTextOf, slowSteeredTextOf, slowProgressingTextOf, stageBudgetExceededOf } from './slow-stage.js'

const room = over => ({
  stages: [
    { title: '对齐', kind: 'decision', state: 'passed', activatedAt: 1, passedAt: 2 },
    { title: '实现', kind: 'deliverable', state: 'active', activatedAt: 1_000 },
  ],
  ...over,
})

test('a step is only slow after the threshold and only while it is active', () => {
  assert.equal(slowStageOf({ room: room(), now: 1_000 + SLOW_STAGE_MS - 1 }), null)
  const slow = slowStageOf({ room: room(), now: 1_000 + SLOW_STAGE_MS + 1 })
  assert.equal(slow.index, 1)
  assert.equal(slow.startedAt, 1_000)
  assert.equal(slow.elapsedMs, SLOW_STAGE_MS + 1)
  assert.match(slowStageTextOf(slow.elapsedMs), /已经用了 8 分钟，比预期慢/)
  // 有人在跑时说的是“先交回”，不是“继续等”。
  assert.match(slowSteeredTextOf(slow.elapsedMs), /先把现在的产物交回/)
  assert.match(slowProgressingTextOf(slow.elapsedMs), /还在继续做/)
  assert.doesNotMatch(slowSteeredTextOf(slow.elapsedMs), /可以继续等/)
  // 已经通过的一步不再报慢。
  assert.equal(slowStageOf({
    room: room({
      stages: [{ title: '实现', kind: 'deliverable', state: 'passed', activatedAt: 1_000, passedAt: 2_000 }],
    }),
    now: 100_000,
  }), null)
})

test('the same step is reported once, and a new activation reports again', () => {
  const messages = [{ meta: { slowStage: 1, slowFrom: 1_000 } }]
  assert.equal(slowStageOf({ room: room(), messages, now: 1_000 + SLOW_STAGE_MS }), null)
  const again = slowStageOf({
    room: room({
      stages: [
        { title: '对齐', kind: 'decision', state: 'passed', activatedAt: 1, passedAt: 2 },
        { title: '实现', kind: 'deliverable', state: 'active', activatedAt: 9_000 },
      ],
    }),
    messages,
    now: 9_000 + SLOW_STAGE_MS,
  })
  assert.equal(again.startedAt, 9_000)
})

test('a step that exceeds the hard budget is surfaced for a stop card', () => {
  assert.equal(stageBudgetExceededOf(room(), 1_000 + STAGE_BUDGET_MS - 1), null)
  const over = stageBudgetExceededOf(room(), 1_000 + STAGE_BUDGET_MS + 1)
  assert.equal(over.index, 1)
  assert.equal(over.elapsedMs, STAGE_BUDGET_MS + 1)
})
