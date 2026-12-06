import assert from 'node:assert/strict'
import test from 'node:test'
import { COMMAND_ACTIONS, COMMAND_BY, STUDIO_COMMANDS } from '../../../../shared/studio-commands.js'
import { queueGateOf, roundGateOf } from './round-gate.js'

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

test('the queue runs an action only for the current active stage', () => {
  assert.equal(queueGateOf({ room: room(), event: event() }), null)
  // 真房：房间停在“对齐中”，旧返工仍把执行官派了进去。
  assert.deepEqual(queueGateOf({
    room: room({ stages: [{ kind: 'deliverable', state: 'pending' }] }),
    event: event(),
  }), { drop: 'stage-not-active' })
  assert.deepEqual(queueGateOf({ room: room({ workRound: null }), event: event() }), { drop: 'round-closed' })
  assert.deepEqual(queueGateOf({
    room: room({ workRound: { id: 'round-2', status: 'active' } }),
    event: event(),
  }), { drop: 'round-changed' })
  assert.deepEqual(queueGateOf({
    room: room({ stages: [{ kind: 'decision', state: 'active' }] }),
    event: event(),
  }), { drop: 'no-stage' })
  assert.deepEqual(queueGateOf({ room: null, event: event() }), { drop: 'no-room' })
})

test('a room waiting on a person defers the queued action instead of dropping it', () => {
  assert.deepEqual(queueGateOf({
    room: room({ pendingDecision: { status: 'open' } }),
    event: event(),
  }), { defer: 'waiting-decision' })
  assert.deepEqual(queueGateOf({
    room: room({ openQuestion: '选哪个？' }),
    event: event(),
  }), { defer: 'waiting-question' })
  assert.deepEqual(queueGateOf({
    room: room({ state: 'paused' }),
    event: event(),
  }), { defer: 'room-paused' })
  // 决策已经回答：不再算等人，动作照常可以跑。
  assert.equal(queueGateOf({
    room: room({ pendingDecision: { status: 'answered' }, openQuestion: null }),
    event: event(),
  }), null)
})

test('a review action goes through the same table', () => {
  assert.equal(queueGateOf({
    room: room(),
    event: { kind: 'studio.review', roundId: 'round-1', payload: { stageIndex: 0 } },
  }), null)
  assert.deepEqual(queueGateOf({
    room: room({ stages: [{ kind: 'deliverable', state: 'passed' }] }),
    event: { kind: 'studio.review', roundId: 'round-1', payload: { stageIndex: 0 } },
  }), { drop: 'stage-not-active' })
})

test('system actions and human actions share the same rows', () => {
  assert.equal(roundGateOf({ room: room(), action: 'work.submit', stageIndex: 0, by: COMMAND_BY.SYSTEM }).ok, true)
  assert.equal(roundGateOf({ room: room(), action: 'verdict.submit', stageIndex: 0, by: COMMAND_BY.SYSTEM }).ok, true)
  assert.equal(roundGateOf({
    room: room({ stages: [{ kind: 'decision', state: 'active' }] }),
    action: 'plan.submit',
    stageIndex: 0,
    by: COMMAND_BY.LEAD,
  }).ok, true)
  // 房间已经不在跑：系统动作同样被同一行拒绝。
  const closed = roundGateOf({
    room: room({ state: 'idle' }),
    action: 'work.submit',
    stageIndex: 0,
    by: COMMAND_BY.SYSTEM,
  })
  assert.equal(closed.ok, false)
  assert.equal(closed.reason, 'room')
})

test('cards are mutually exclusive and answers require an open card', () => {
  const asked = roundGateOf({
    room: room({ openQuestion: '先说清楚' }),
    action: 'decision.ask',
    by: COMMAND_BY.LEAD,
  })
  assert.equal(asked.ok, false)
  assert.equal(asked.reason, 'requires')
  assert.equal(roundGateOf({
    room: room({ pendingDecision: { status: 'open' } }),
    action: 'decision.answer',
  }).ok, true)
  assert.equal(roundGateOf({ room: room(), action: 'decision.answer' }).reason, 'requires')
  assert.equal(roundGateOf({ room: room({ openQuestion: '?' }), action: 'question.answer' }).ok, true)
  assert.equal(roundGateOf({ room: room(), action: 'contract.approve' }).reason, 'requires')
  assert.equal(roundGateOf({
    room: room({ workRound: { id: 'round-1', status: 'active', contractApproval: 'pending' } }),
    action: 'contract.approve',
  }).ok, true)
})

test('an unknown action is refused, not silently allowed', () => {
  assert.equal(roundGateOf({ room: room(), action: 'do-something' }).ok, false)
})

test('every command row owns its action names; no duplicate action', () => {
  const seen = new Map()
  for (const command of STUDIO_COMMANDS) {
    assert.ok(Array.isArray(command.actions) && command.actions.length > 0, `${command.id} has actions`)
    for (const action of command.actions) {
      assert.equal(seen.has(action), false, `duplicate action ${action}`)
      seen.set(action, command.id)
      assert.equal(COMMAND_ACTIONS[action], command.id)
    }
  }
  assert.deepEqual(Object.fromEntries(seen), COMMAND_ACTIONS)
})

test('planner stop and resume use the same round rows as the table', () => {
  assert.equal(roundGateOf({
    room: room(),
    action: 'round.stop',
    by: COMMAND_BY.LEAD,
  }).ok, true)
  assert.equal(roundGateOf({
    room: room({ workRound: { id: 'round-1', status: 'stopped' } }),
    action: 'round.resume',
    by: COMMAND_BY.LEAD,
  }).ok, true)
  // 已经停了的一轮不能再停；没停的一轮不能继续。
  assert.equal(roundGateOf({
    room: room({ workRound: { id: 'round-1', status: 'stopped' } }),
    action: 'round.stop',
    by: COMMAND_BY.LEAD,
  }).ok, false)
  assert.equal(roundGateOf({
    room: room(),
    action: 'round.resume',
    by: COMMAND_BY.LEAD,
  }).ok, false)
})
