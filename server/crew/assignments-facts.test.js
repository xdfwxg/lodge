import assert from 'node:assert/strict'
import test from 'node:test'
import { createAssignment, recordFact, statusOfAssignmentFacts, transitionAssignment } from './assignments.js'
import { withAssignments } from './testing/room.js'

const makeStore = () => withAssignments({
  readRoom: () => ({ id: 'room-1', members: [{ id: 'planner' }, { id: 'executor' }] }),
  appendEvent: () => {},
})

const create = (store, overrides = {}) => createAssignment({
  store,
  roomId: 'room-1',
  stageIndex: 0,
  fromMemberId: 'planner',
  toMemberId: 'executor',
  ...overrides,
})

test('a new assignment has no facts and derives created', () => {
  const store = makeStore()
  const assignment = create(store)
  assert.equal(assignment.status, 'created')
  assert.equal(assignment.sentAt, null)
  assert.equal(assignment.submittedAt, null)
  assert.equal(assignment.closedAt, null)
})

test('sending and submitting are facts; the latest submission wins until close', () => {
  const store = makeStore()
  const assignment = create(store)
  recordFact(store, assignment.id, { sentAt: 1000 })
  assert.equal(store.readAssignment(assignment.id).status, 'sent')
  assert.equal(store.readAssignment(assignment.id).sentAt, 1000)
  // 第二次 sentAt 不覆盖第一次：发送是一次性事实。
  recordFact(store, assignment.id, { sentAt: 2000 })
  assert.equal(store.readAssignment(assignment.id).sentAt, 1000)

  recordFact(store, assignment.id, { submittedAt: 3000 })
  assert.equal(store.readAssignment(assignment.id).status, 'reported')
  // 补交是最近一次交回，不是新状态。
  recordFact(store, assignment.id, { submittedAt: 4000 })
  assert.equal(store.readAssignment(assignment.id).submittedAt, 4000)
  assert.equal(store.readAssignment(assignment.id).closedAt, null)
})

test('closing is set-once and rejects later facts', () => {
  const store = makeStore()
  const assignment = create(store)
  recordFact(store, assignment.id, { sentAt: 1000 })
  recordFact(store, assignment.id, { submittedAt: 2000 })
  const closed = recordFact(store, assignment.id, { closedAt: 3000, closeReason: 'passed' })
  assert.equal(closed.status, 'passed')
  assert.equal(closed.closeReason, 'passed')
  assert.equal(closed.finishedAt, 3000)

  assert.equal(recordFact(store, assignment.id, { closedAt: 4000, closeReason: 'rejected' }), null)
  assert.equal(recordFact(store, assignment.id, { submittedAt: 5000 }), null)
  assert.equal(store.readAssignment(assignment.id).closeReason, 'passed')
})

test('a delivery failure is not a close; resending returns it to sent', () => {
  const store = makeStore()
  const assignment = create(store)
  recordFact(store, assignment.id, { deliveryFailedAt: 1000 })
  assert.equal(store.readAssignment(assignment.id).status, 'failed')
  assert.equal(store.readAssignment(assignment.id).closedAt, null)

  recordFact(store, assignment.id, { sentAt: 2000 })
  assert.equal(store.readAssignment(assignment.id).status, 'sent')
  assert.equal(store.readAssignment(assignment.id).deliveryFailedAt, 1000)
  assert.equal(store.readAssignment(assignment.id).finishedAt, null)
})

test('the legacy transition adapter records the same facts', () => {
  const store = makeStore()
  const assignment = create(store)
  transitionAssignment(store, assignment.id, 'sent')
  assert.equal(store.readAssignment(assignment.id).status, 'sent')
  assert.equal(typeof store.readAssignment(assignment.id).sentAt, 'number')

  transitionAssignment(store, assignment.id, 'reported', { turnId: 't-1', evidenceIds: ['e-1'] })
  assert.equal(store.readAssignment(assignment.id).status, 'reported')
  assert.equal(store.readAssignment(assignment.id).turnId, 't-1')

  transitionAssignment(store, assignment.id, 'passed', { verdictIds: ['v-1'] })
  assert.equal(store.readAssignment(assignment.id).status, 'passed')
  assert.equal(store.readAssignment(assignment.id).closeReason, 'passed')
  assert.equal(typeof store.readAssignment(assignment.id).closedAt, 'number')
})

test('status is derived from facts, never the other way around', () => {
  assert.equal(statusOfAssignmentFacts({}), 'created')
  assert.equal(statusOfAssignmentFacts({ sentAt: 1 }), 'sent')
  assert.equal(statusOfAssignmentFacts({ sentAt: 1, submittedAt: 2 }), 'reported')
  assert.equal(statusOfAssignmentFacts({ sentAt: 1, submittedAt: 2, closedAt: 3, closeReason: 'rejected' }), 'rejected')
  assert.equal(statusOfAssignmentFacts({ deliveryFailedAt: 1 }), 'failed')
})
