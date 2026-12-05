import assert from 'node:assert/strict'
import test from 'node:test'
import { reduceTurnFate } from './turn-capture-reducer.js'

const room = {
  id: 'room-1',
  members: [{ id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor' }],
  stages: [{ kind: 'deliverable', state: 'active', activatedAt: 100_000 }],
}

const context = (overrides = {}) => ({
  room,
  role: 'worker',
  roleKind: 'executor',
  memberId: 'executor',
  startedAt: null,
  stageActivatedAt: null,
  assignment: null,
  stopReason: '',
  pausedByUser: false,
  nudgedSinceSubmit: false,
  sendAvailable: true,
  toolCalls: 1,
  reply: 'done',
  pendingForMember: false,
  ...overrides,
})

const openAssignment = {
  id: 'as-1',
  toMemberId: 'executor',
  reason: 'dispatch',
  sentAt: 200_000,
}

test('a late worker turn is stale before anything else', () => {
  const stale = reduceTurnFate(context({
    startedAt: 10_000,
    stageActivatedAt: 100_000,
    stopReason: 'incomplete',
    assignment: openAssignment,
  }))
  assert.equal(stale.outcome, 'stale')
  assert.equal(stale.stale.reason, 'stage-started')
})

test('an assignment older than the current handoff is stale even without a stage time', () => {
  const stale = reduceTurnFate(context({
    startedAt: 100_000,
    assignment: openAssignment,
  }))
  assert.equal(stale.outcome, 'stale')
  assert.equal(stale.stale.reason, 'assignment')
})

test('a user pause is a pause, not a failure', () => {
  const fate = reduceTurnFate(context({
    stopReason: 'stopped',
    pausedByUser: true,
    assignment: openAssignment,
  }))
  assert.equal(fate.outcome, 'paused')
})

test('an incomplete open assignment gets exactly one nudge', () => {
  const fate = reduceTurnFate(context({
    stopReason: 'incomplete',
    assignment: openAssignment,
  }))
  assert.equal(fate.outcome, 'nudge')
  assert.match(fate.stop.nudge.join('\n'), /submit_work/)

  const alreadyNudged = reduceTurnFate(context({
    stopReason: 'incomplete',
    assignment: openAssignment,
    nudgedSinceSubmit: true,
  }))
  assert.equal(alreadyNudged.outcome, 'stopped')
  assert.equal(alreadyNudged.stop.action, 'close')
})

test('a stopped turn without an assignment closes directly', () => {
  const fate = reduceTurnFate(context({ stopReason: 'failed', assignment: null }))
  assert.equal(fate.outcome, 'stopped')
  assert.equal(fate.stop.stopLabel, 'failed')
})

test('an empty turn is dropped when the member is waiting in parallel', () => {
  const empty = reduceTurnFate(context({ toolCalls: 0, reply: '' }))
  assert.equal(empty.outcome, 'empty')
  const pending = reduceTurnFate(context({ toolCalls: 0, reply: '', pendingForMember: true }))
  assert.equal(pending.outcome, 'empty-dropped')
})

test('a turn with a reply or tool call is captured', () => {
  assert.equal(reduceTurnFate(context()).outcome, 'captured')
  assert.equal(reduceTurnFate(context({ reply: 'ok' })).outcome, 'captured')
  assert.equal(reduceTurnFate(context({ toolCalls: 0, reply: '', stopReason: 'completed' })).outcome, 'empty')
})

test('stop wins over empty when both conditions hold', () => {
  const fate = reduceTurnFate(context({ toolCalls: 0, reply: '', stopReason: 'failed' }))
  assert.equal(fate.outcome, 'stopped')
})

test('the reducer does not depend on a store or mutate its input', () => {
  const input = context({ assignment: openAssignment, stopReason: 'incomplete' })
  const before = JSON.stringify(input)
  assert.equal(reduceTurnFate(input).outcome, 'nudge')
  assert.equal(JSON.stringify(input), before)
})
