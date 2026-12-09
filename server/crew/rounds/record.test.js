import assert from 'node:assert/strict'
import test from 'node:test'
import { buildRound, buildRoundFromRoom, previousDeliveryOf, roundSummaryOf } from './record.js'

const room = { id: 'room-1', goal: '保存后刷新仍生效', name: '设置页保存' }

test('a new round gets its own goal id', () => {
  const first = buildRound({ room, goal: room.goal })
  const second = buildRound({ room, goal: room.goal })
  assert.match(first.goalId, /^goal-/)
  assert.notEqual(first.goalId, second.goalId)
})

test('a round keeps an explicitly passed goal id', () => {
  const round = buildRound({ room, goal: room.goal, goalId: 'goal-fixed' })
  assert.equal(round.goalId, 'goal-fixed')
})

test('a round built from a room also gets a goal id', () => {
  const round = buildRoundFromRoom({ room })
  assert.match(round.goalId, /^goal-/)
  assert.equal(roundSummaryOf(round).goalId, round.goalId)
})

test('work stages get a step id and contract revision at round build', () => {
  const round = buildRound({
    room,
    goal: room.goal,
    plan: { contract: { revision: 2 } },
    stages: [
      { title: '实现', kind: 'deliverable' },
      { title: '收尾', kind: 'decision', spine: true },
    ],
  })
  assert.equal(round.stages[0].stepId, `${round.goalId}:${round.id}:step-0`)
  assert.equal(round.stages[0].contractRevision, 2)
  assert.equal(round.stages[1].stepId, undefined)
  assert.equal(round.stages[1].contractRevision, undefined)
})

test('a finished round leaves a small summary the next delivery can compare against', () => {
  const previous = previousDeliveryOf({
    status: 'completed',
    startedAt: 1_000,
    completedAt: 151_000,
    usage: { turns: 5, costMicroUsd: 12_000, costStatus: 'reported' },
    deliverySnapshot: {
      stages: [
        { passed: true, ncrCount: 1, changedFiles: ['a.js', 'b.js'] },
        { passed: true, ncrCount: 0, changedFiles: ['b.js'] },
      ],
    },
  })
  assert.equal(previous.files, 2)
  assert.equal(previous.reworks, 1)
  assert.equal(previous.turns, 5)
  assert.equal(previous.costMicroUsd, 12_000)
  assert.equal(previous.durationMs, 150_000)
  assert.equal(previous.passed, true)
  assert.equal(previousDeliveryOf(null), null)
})

test('a new round does not inherit the previous round facts', () => {
  const previous = {
    ...room,
    sessionEpoch: 3,
    scopeGrants: { 0: { worker: ['src/a.js'] } },
    boundaryRetries: { '0:1': 2 },
    selfCheckRetries: { 'check-1': 1 },
    reviewRetried: { evidenceId: 'ev-old', retried: true, at: 1 },
    supplement: { stage: 0, targets: ['worker'], at: 1 },
  }
  for (const next of [buildRoundFromRoom({ room: previous }), buildRound({ room: previous, goal: room.goal })]) {
    assert.equal(next.sessionEpoch, 0)
    assert.deepEqual(next.scopeGrants, {})
    assert.deepEqual(next.boundaryRetries, {})
    assert.deepEqual(next.selfCheckRetries, {})
    assert.equal(next.reviewRetried, null)
    assert.equal(next.supplement, null)
  }
})
