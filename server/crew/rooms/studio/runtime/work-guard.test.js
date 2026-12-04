import assert from 'node:assert/strict'
import test from 'node:test'
import { workGateOf } from './work-guard.js'

const room = over => ({
  state: 'active',
  workRound: { id: 'round-1', status: 'active' },
  stages: [{ kind: 'deliverable', state: 'active' }],
  ...over,
})
const event = over => ({
  kind: 'studio.dispatch',
  roundId: 'round-1',
  payload: { stageIndex: 0 },
  ...over,
})

test('a queued dispatch runs only for the current active stage', () => {
  assert.equal(workGateOf({ room: room(), event: event() }), null)
  // 这一步已经不在等：旧返工不能再把执行官派进去（真房：房间停在“对齐中”，执行官却开工了）。
  assert.deepEqual(workGateOf({
    room: room({ stages: [{ kind: 'deliverable', state: 'pending' }] }),
    event: event(),
  }), { drop: 'stage-not-active' })
  assert.deepEqual(workGateOf({ room: room({ workRound: null }), event: event() }), { drop: 'round-closed' })
  assert.deepEqual(workGateOf({
    room: room({ workRound: { id: 'round-2', status: 'active' } }),
    event: event(),
  }), { drop: 'round-changed' })
  assert.deepEqual(workGateOf({
    room: room({ stages: [{ kind: 'decision', state: 'active' }] }),
    event: event(),
  }), { drop: 'no-stage' })
  assert.deepEqual(workGateOf({ room: null, event: event() }), { drop: 'no-room' })
})

test('a room waiting on a person defers the action instead of dropping it', () => {
  assert.deepEqual(workGateOf({
    room: room({ pendingDecision: { status: 'open' } }),
    event: event(),
  }), { defer: 'waiting-decision' })
  assert.deepEqual(workGateOf({
    room: room({ openQuestion: '选哪个？' }),
    event: event(),
  }), { defer: 'waiting-question' })
  assert.deepEqual(workGateOf({
    room: room({ state: 'paused' }),
    event: event(),
  }), { defer: 'room-paused' })
  // 决策已经回答：不再算等人，动作照常可以跑。
  assert.equal(workGateOf({
    room: room({ pendingDecision: { status: 'answered' }, openQuestion: null }),
    event: event(),
  }), null)
})

test('a review action is guarded the same way', () => {
  assert.deepEqual(workGateOf({
    room: room({ stages: [{ kind: 'deliverable', state: 'passed' }] }),
    event: { kind: 'studio.review', roundId: 'round-1', payload: { stageIndex: 0 } },
  }), { drop: 'stage-not-active' })
})
