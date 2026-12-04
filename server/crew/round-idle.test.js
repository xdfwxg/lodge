import assert from 'node:assert/strict'
import test from 'node:test'
import { idleRoundOf } from './round-idle.js'

const room = over => ({
  state: 'active',
  ...over,
  workRound: {
    id: 'round-1',
    status: 'active',
    updatedAt: 1_000,
    stages: [
      { title: '对齐', spine: true, state: 'passed' },
      { title: '实现', state: 'active' },
    ],
    obligations: [],
    ...(over?.workRound ?? {}),
  },
})

test('an active round with no open obligation and no human wait is idle', () => {
  const hit = idleRoundOf({ room: room({}), now: 1_000 + 60_000 })
  assert.deepEqual(hit, { roundId: 'round-1', stageIndex: 1, idleFor: 60_000 })
})

test('a young round is not reported yet', () => {
  assert.equal(idleRoundOf({ room: room({}), now: 1_000 + 59_999 }), null)
})

test('an open obligation, a human wait or a paused room is not idle', () => {
  const withObligation = room({ workRound: { obligations: [{ id: 'o1', state: 'open' }] } })
  assert.equal(idleRoundOf({ room: withObligation, now: 200_000 }), null)
  const waiting = room({ openQuestion: '选哪个？' })
  assert.equal(idleRoundOf({ room: waiting, now: 200_000 }), null)
  const approval = room({ workRound: { contractApproval: 'pending' } })
  assert.equal(idleRoundOf({ room: approval, now: 200_000 }), null)
  const paused = room({ state: 'paused' })
  assert.equal(idleRoundOf({ room: paused, now: 200_000 }), null)
})

test('the same state is reported once, not every tick', () => {
  const reported = room({ workRound: { idleReportedAt: 1_000 } })
  assert.equal(idleRoundOf({ room: reported, now: 200_000 }), null)
})
