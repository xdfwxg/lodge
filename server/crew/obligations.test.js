import assert from 'node:assert/strict'
import test from 'node:test'
import { OBLIGATION_ACTOR, actingClaimOf, obligationsOf } from './obligations.js'

const NOW = 10_000_000
const START = NOW - 1000

const room = overrides => ({
  id: 'room-1',
  roomType: 'studio',
  state: 'active',
  stages: [{ kind: 'deliverable', state: 'active' }],
  assignments: [],
  busyMembers: [],
  turnQueue: [],
  approvals: [],
  ...overrides,
})

const assignment = overrides => ({
  id: 'a-1',
  roomId: 'room-1',
  stageIndex: 0,
  reason: 'dispatch',
  sentAt: NOW - 1000,
  createdAt: NOW - 1000,
  ...overrides,
})

const obligationsOfRoom = (assignments, overrides = {}, messages = []) => obligationsOf({
  room: room({ assignments, ...overrides }),
  assignments,
  messages,
  stageIndex: 0,
  sinceProgress: START,
})

test('a stage with no assignment owes the platform a start', () => {
  const [first] = obligationsOfRoom([])
  assert.equal(first.actor, OBLIGATION_ACTOR.platform)
  assert.equal(first.action, 'start')
  assert.equal('dueAt' in first, false)
})

test('an open handoff owes the worker an execution', () => {
  const [first] = obligationsOfRoom([assignment({ toMemberId: 'worker' })])
  assert.equal(first.actor, OBLIGATION_ACTOR.worker)
  assert.equal(first.action, 'execute')
  assert.equal(first.memberId, 'worker')
  assert.equal('dueAt' in first, false)
})

test('a handoff that has waited a long time is still the same obligation', () => {
  const stale = assignment({ toMemberId: 'worker', sentAt: NOW - 3 * 60_000, createdAt: NOW - 3 * 60_000 })
  const [first] = obligationsOfRoom([stale])
  assert.equal(first.because, 'awaiting-worker')
  assert.equal(first.actor, OBLIGATION_ACTOR.worker)
})

test('a report owes the verifier a review, then the planner a route after a verdict', () => {
  const reported = assignment({ submittedAt: NOW - 5000 })
  const [review] = obligationsOfRoom([reported])
  assert.equal(review.actor, OBLIGATION_ACTOR.verifier)
  assert.equal(review.action, 'review')
  assert.equal('dueAt' in review, false)

  const verdict = { id: 'v-1', kind: 'verdict', ts: NOW - 4000, meta: { stage: 0, pass: true } }
  const [route] = obligationsOfRoom([reported], {}, [verdict])
  assert.equal(route.actor, OBLIGATION_ACTOR.planner)
  assert.equal(route.action, 'route')
  assert.equal('dueAt' in route, false)
})

test('a person waiting is an obligation without a due time', () => {
  for (const [overrides, action] of [
    [{ pendingDecision: { status: 'open', stage: 0, question: '选哪条？' } }, 'decide'],
    [{ openQuestion: '要 A 还是 B？' }, 'answer'],
    [{ approvals: [{ state: 'pending' }] }, 'approve'],
  ]) {
    const human = obligationsOfRoom([], overrides)[0]
    assert.equal(human.actor, OBLIGATION_ACTOR.human)
    assert.equal(human.action, action)
    assert.equal('dueAt' in human, false)
  }
})

test('only a running turn or a busy member claims an obligation', () => {
  assert.equal(actingClaimOf(room()), null)
  assert.deepEqual(actingClaimOf(room({ turnQueue: [{ state: 'running', memberId: 'worker' }] })), { memberId: 'worker', kind: 'turn' })
  assert.deepEqual(actingClaimOf(room({ busyMembers: ['verifier'] })), { memberId: 'verifier', kind: 'turn' })
  assert.equal(actingClaimOf(room({ turnQueue: [{ state: 'queued', memberId: 'worker' }] })), null)
})
