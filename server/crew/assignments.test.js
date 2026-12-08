import assert from 'node:assert/strict'
import test from 'node:test'
import { assignmentForTurn, closeAssignment, createAssignment, currentDispatchAssignment, markDeliveryFailed, markSent, markSubmitted, updateAssignment } from './assignments.js'
import { dispatchFrom, tasksFrom } from './assignment-projections.js'
import { compactRoom, pageAssignments } from './assignment-history.js'
import { withAssignments } from './testing/room.js'

const makeStore = (room, messages = []) => {
  const writes = []
  const store = withAssignments({
    readRooms: () => [room],
    readRoom: () => room,
    readMessages: () => messages,
    upsertMessage: message => {
      const index = messages.findIndex(item => item.id === message.id)
      if (index >= 0) messages[index] = message
    },
    writeRoom: value => writes.push(value.id),
  })
  return { store, messages, writes }
}

test('each new handoff to the same member is its own row', () => {
  const room = {
    id: 'room-1',
    members: [{ id: 'lead' }, { id: 'worker' }],
    stages: [{ title: 'impl', kind: 'deliverable', state: 'active' }],
  }
  const { store } = makeStore(room)
  const first = createAssignment({ store, roomId: 'room-1', stageIndex: 0, fromMemberId: 'lead', toMemberId: 'worker' })
  const second = createAssignment({ store, roomId: 'room-1', stageIndex: 0, fromMemberId: 'lead', toMemberId: 'worker', reason: 'rework' })
  assert.notEqual(first.id, second.id)
  assert.equal(first.reason, 'dispatch')
  assert.equal(second.reason, 'rework')
})

test('a work failure closes the attempt; a delivery failure can be resent', () => {
  const room = {
    id: 'room-1',
    members: [{ id: 'lead' }, { id: 'worker' }],
    stages: [{ title: 'impl', kind: 'deliverable', state: 'active' }],
  }
  const { store } = makeStore(room)
  const worked = createAssignment({ store, roomId: 'room-1', stageIndex: 0, fromMemberId: 'lead', toMemberId: 'worker' })
  markSent(store, worked.id)
  closeAssignment(store, worked.id, 'failed')
  assert.equal(markSent(store, worked.id), null)

  const undelivered = createAssignment({ store, roomId: 'room-1', stageIndex: 0, fromMemberId: 'lead', toMemberId: 'worker', reason: 'rework' })
  markDeliveryFailed(store, undelivered.id)
  assert.equal(typeof markSent(store, undelivered.id)?.sentAt, 'number')
})

test('an assignment id cannot be reused by another room', () => {
  const { store } = makeStore({ id: 'room-1', members: [{ id: 'lead' }, { id: 'worker' }], stages: [] })
  createAssignment({ store, roomId: 'room-1', stageIndex: 0, fromMemberId: 'lead', toMemberId: 'worker', id: 'as-shared' })
  assert.throws(() => createAssignment({
    store,
    roomId: 'room-2',
    stageIndex: 0,
    fromMemberId: 'lead',
    toMemberId: 'worker',
    id: 'as-shared',
  }), /另一个房间/)
  assert.equal(store.readAssignment('as-shared', 'room-2'), null)
})

test('a handoff row carries facts only, never a status or a lease copy', () => {
  const room = {
    id: 'room-1',
    members: [{ id: 'lead' }, { id: 'worker' }],
    stages: [{ title: 'impl', kind: 'deliverable', state: 'active' }],
  }
  const { store } = makeStore(room)
  const assignment = createAssignment({ store, roomId: 'room-1', stageIndex: 0, fromMemberId: 'lead', toMemberId: 'worker' })
  assert.equal('status' in assignment, false)
  assert.equal('lease' in assignment, false)
})

test('derived fields cannot be written back onto the fact row', () => {
  const room = {
    id: 'room-1',
    members: [{ id: 'lead' }, { id: 'worker' }],
    stages: [{ title: 'impl', kind: 'deliverable', state: 'active' }],
  }
  const { store } = makeStore(room)
  const assignment = createAssignment({ store, roomId: 'room-1', stageIndex: 0, fromMemberId: 'lead', toMemberId: 'worker' })
  assert.throws(() => markSent(store, assignment.id, { status: 'working' }), /must not be written/)
  assert.throws(() => updateAssignment(store, assignment.id, { turnId: 'turn-1' }), /must not be written/)
  assert.throws(() => closeAssignment(store, assignment.id, 'passed', { phase: 'closed' }), /must not be written/)
  assert.equal(store.readAssignment(assignment.id).status, undefined)
})

test('a turn stays with the assignment whose claim id it carries', () => {
  const room = {
    id: 'room-1',
    members: [{ id: 'lead' }, { id: 'worker' }],
    stages: [{ title: 'impl', kind: 'deliverable', state: 'active' }],
  }
  const { store } = makeStore(room)
  store.writeAssignment({
    id: 'as-old', roomId: 'room-1', stageIndex: 0, fromMemberId: 'lead', toMemberId: 'worker',
    reason: 'dispatch', sentAt: 100, submittedAt: 200,
    createdAt: 1, context: {},
  })
  store.writeAssignment({
    id: 'as-new', roomId: 'room-1', stageIndex: 0, fromMemberId: 'lead', toMemberId: 'worker',
    reason: 'rework', sentAt: 300, createdAt: 2, context: {},
  })
  // 迟到回合靠自己的 claim id 归因，不靠开始时间的窗口。
  assert.equal(assignmentForTurn(store, 'room-1', 0, 'worker', 'as-old').id, 'as-old')
  assert.equal(assignmentForTurn(store, 'room-1', 0, 'worker', 'as-new').id, 'as-new')
  // claim 指向别的成员或阶段：不认。
  assert.equal(assignmentForTurn(store, 'room-1', 0, 'other', 'as-old'), null)
  assert.equal(assignmentForTurn(store, 'room-1', 1, 'worker', 'as-old'), null)
  // 没认领：只有唯一一条未收口交接时才归给它。
  assert.equal(assignmentForTurn(store, 'room-1', 0, 'worker', null).id, 'as-new')
})

test('dispatch and tasks project from assignments without the room', () => {
  const assignments = [
    { id: 'a1', stageIndex: 0, toMemberId: 'w1', reason: 'dispatch', submittedAt: 1, context: { base: 'base' }, createdAt: 1 },
    { id: 'a2', stageIndex: 0, toMemberId: 'w2', reason: 'dispatch', sentAt: 2, context: { base: 'base' }, createdAt: 2 },
  ]
  const dispatch = dispatchFrom(assignments, 0)
  assert.deepEqual(dispatch.workers, ['w1', 'w2'])
  assert.deepEqual(dispatch.pending, ['w2'])
  assert.equal(dispatch.base, 'base')
  const tasks = tasksFrom(assignments, 0, id => id.toUpperCase())
  assert.deepEqual(tasks.map(task => [task.title, task.status]), [['W1', 'reported'], ['W2', 'working']])
})

test('the current turn reads the latest sent handoff, so a repair scope is not lost', () => {
  const { store } = makeStore({ id: 'room-1', stages: [] })
  store.writeAssignment({
    id: 'as-old', roomId: 'room-1', stageIndex: 0, fromMemberId: 'lead', toMemberId: 'worker',
    reason: 'dispatch', sentAt: 100, submittedAt: 200, createdAt: 1, context: {},
  })
  store.writeAssignment({
    id: 'as-repair', roomId: 'room-1', stageIndex: 0, fromMemberId: 'lead', toMemberId: 'worker',
    reason: 'rework', sentAt: 300, createdAt: 2, context: { repairScope: ['src/a.js'] },
  })
  const current = currentDispatchAssignment(store, 'room-1', 0, 'worker')
  assert.equal(current.id, 'as-repair')
  assert.deepEqual(current.context.repairScope, ['src/a.js'])
})

test('a dispatch that never reached its member is failed, not still pending', () => {
  const assignments = [
    { id: 'a1', stageIndex: 0, toMemberId: 'w1', reason: 'dispatch', submittedAt: 1, context: {}, createdAt: 1 },
    { id: 'a2', stageIndex: 0, toMemberId: 'w2', reason: 'dispatch', deliveryFailedAt: 2, context: {}, createdAt: 2 },
  ]
  const dispatch = dispatchFrom(assignments, 0)
  // 没人被叫醒，就没人在回报：并行合并不能等一个不会来的结果。
  assert.deepEqual(dispatch.pending, [])
  assert.deepEqual(dispatch.failed, ['w2'])
  // 同一条交接重发成功之后重新算等待。
  const retried = dispatchFrom([
    assignments[0],
    { ...assignments[1], sentAt: 3 },
  ], 0)
  assert.deepEqual(retried.pending, ['w2'])
  assert.deepEqual(retried.failed, [])
})

const seed = (store, over) => store.writeAssignment({
  id: 'as-1',
  roomId: 'room-1',
  stageIndex: 0,
  fromMemberId: 'lead',
  toMemberId: 'worker',
  reason: 'dispatch',
  brief: {},
  context: {},
  createdAt: 1,
  updatedAt: 1,
  ...over,
})

test('every recorded fact leaves one audit event', () => {
  const { store } = makeStore({ id: 'room-1', stages: [] })
  seed(store)
  const events = []
  store.appendEvent = (roomId, type, payload) => events.push({ roomId, type, payload })
  markSubmitted(store, 'as-1')
  closeAssignment(store, 'as-1', 'passed')
  assert.deepEqual(events.map(item => item.type), ['assignment.submitted', 'assignment.closed'])
  assert.equal(events[0].payload.memberId, 'worker')
  assert.equal(events[1].payload.closeReason, 'passed')
})

test('assignment history pages from newest to oldest with a cursor', () => {
  const { store } = makeStore({ id: 'room-1', stages: [] })
  for (let at = 1; at <= 5; at += 1) seed(store, { id: `as-${at}`, createdAt: at })
  const first = pageAssignments(store, 'room-1', { limit: 2 })
  assert.deepEqual(first.items.map(item => item.id), ['as-4', 'as-5'])
  assert.equal(first.hasMore, true)
  assert.equal(first.next, 'as-4')
  const second = pageAssignments(store, 'room-1', { limit: 2, before: first.next })
  assert.deepEqual(second.items.map(item => item.id), ['as-2', 'as-3'])
  assert.equal(second.next, 'as-2')
  const last = pageAssignments(store, 'room-1', { limit: 2, before: second.next })
  assert.deepEqual(last.items.map(item => item.id), ['as-1'])
  assert.equal(last.hasMore, false)
  assert.equal(last.next, null)
})

test('pruning keeps open work and the newest terminal assignments', () => {
  const { store } = makeStore({ id: 'room-1', stages: [] })
  for (let at = 1; at <= 5; at += 1) seed(store, { id: `as-${at}`, closedAt: at, closeReason: 'passed', createdAt: at })
  seed(store, { id: 'as-open', sentAt: 6, createdAt: 6 })
  assert.equal(compactRoom(store, 'room-1', { keep: 2 }), 3)
  assert.deepEqual(store.readAssignments('room-1').map(item => item.id), ['as-4', 'as-5', 'as-open'])
})

test('creating an existing assignment again never overwrites its result', () => {
  const { store } = makeStore({ id: 'room-1', stages: [] })
  const first = createAssignment({
    store,
    id: 'as-fixed',
    roomId: 'room-1',
    stageIndex: 0,
    toMemberId: 'worker',
    evidenceIds: ['e1'],
  })
  store.updateAssignment('as-fixed', assignment => {
    assignment.submittedAt = 1
    assignment.resultText = 'done'
    return true
  })
  const second = createAssignment({
    store,
    id: 'as-fixed',
    roomId: 'room-1',
    stageIndex: 0,
    toMemberId: 'worker',
  })
  assert.equal(second.id, first.id)
  const stored = store.readAssignment('as-fixed')
  assert.equal(stored.submittedAt, 1)
  assert.equal(stored.resultText, 'done')
  assert.deepEqual(stored.evidenceIds, ['e1'])
})

test('assignment targets are explicit and stay inside the room', () => {
  const { store } = makeStore({ id: 'room-1', stages: [], members: [{ id: 'worker' }] })
  assert.throws(
    () => createAssignment({ store, roomId: 'room-1', stageIndex: 0, toMemberId: 'ghost' }),
    /不在房间/,
  )
})
