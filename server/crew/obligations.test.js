import assert from 'node:assert/strict'
import test from 'node:test'
import { OBLIGATION_ACTOR, claimsOf, obligationsOf } from './obligations.js'

const NOW = 10_000_000
const MINUTE = 60_000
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
  now: NOW,
  idleMs: 2 * MINUTE,
  reviewStartMs: MINUTE,
  stageIndex: 0,
  sinceProgress: START,
})

test('a stage with no assignment owes the platform a start, with a due time', () => {
  const [first] = obligationsOfRoom([])
  assert.equal(first.actor, OBLIGATION_ACTOR.platform)
  assert.equal(first.action, 'start')
  assert.equal(first.dueAt, START + 2 * MINUTE)
})

test('an open handoff owes the worker an execution but is not overdue by itself', () => {
  const [first] = obligationsOfRoom([assignment({ toMemberId: 'worker' })])
  assert.equal(first.actor, OBLIGATION_ACTOR.worker)
  assert.equal(first.action, 'execute')
  assert.equal(first.memberId, 'worker')
  assert.equal(first.dueAt, null)
})

test('a handoff nobody picked up becomes an overdue execution', () => {
  const stale = assignment({ toMemberId: 'worker', sentAt: NOW - 3 * MINUTE, createdAt: NOW - 3 * MINUTE })
  const [first] = obligationsOfRoom([stale])
  assert.equal(first.because, 'lost-handoff')
  assert.equal(first.dueAt, 0)
  assert.ok(first.dueAt <= NOW)
})

test('a report owes the verifier a review, then the planner a route after a verdict', () => {
  const reported = assignment({ submittedAt: NOW - 5000 })
  const [review] = obligationsOfRoom([reported])
  assert.equal(review.actor, OBLIGATION_ACTOR.verifier)
  assert.equal(review.action, 'review')
  assert.equal(review.dueAt, NOW - 5000 + MINUTE)

  const verdict = { id: 'v-1', kind: 'verdict', ts: NOW - 4000, meta: { stage: 0, pass: true } }
  const [route] = obligationsOfRoom([reported], {}, [verdict])
  assert.equal(route.actor, OBLIGATION_ACTOR.planner)
  assert.equal(route.action, 'route')
  assert.equal(route.dueAt, null)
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
    assert.equal(human.dueAt, null)
  }
})

test('only a running turn or a busy member claims an obligation', () => {
  assert.equal(claimsOf(room()), null)
  assert.deepEqual(claimsOf(room({ turnQueue: [{ state: 'running', memberId: 'worker' }] })), { memberId: 'worker', kind: 'turn' })
  assert.deepEqual(claimsOf(room({ busyMembers: ['verifier'] })), { memberId: 'verifier', kind: 'turn' })
  assert.equal(claimsOf(room({ turnQueue: [{ state: 'queued', memberId: 'worker' }] })), null)
})
