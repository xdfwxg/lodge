import assert from 'node:assert/strict'
import test from 'node:test'
import {
  activeWaitsOf,
  closeWait,
  closeWaitsOfKind,
  currentWaitOf,
  openWait,
  sweepOverdueWaits,
  waitsOf,
} from './waits.js'

const harness = (room = {}) => {
  const state = {
    room: { state: 'active', stages: [{ state: 'active' }], workRound: { waits: [] }, ...room },
    events: [],
    messages: [],
  }
  state.store = {
    readRoom: () => state.room,
    updateRound: (_roomId, mutate) => {
      state.room.workRound.waits = state.room.workRound.waits ?? []
      const change = mutate(state.room.workRound)
      if (change === null) return null
      for (const event of change.events ?? []) state.events.push(event)
      return state.room
    },
    appendEvent: (_roomId, type, payload) => state.events.push({ type, payload }),
    appendMessage: (_roomId, message) => state.messages.push(message),
  }
  return state
}

test('a review request opens one wait for the verifier', () => {
  const h = harness()
  openWait({ store: h.store, roomId: 'r1', kind: 'review', stage: 0, owner: 'verifier' })
  assert.equal(waitsOf(h.room).length, 1)
  const wait = currentWaitOf(h.room)
  assert.equal(wait.kind, 'review')
  assert.equal(wait.owner, 'verifier')
  assert.equal(wait.expectedEvent, 'review.verdict')
  assert.equal(wait.label, '验收员的结论')
  assert.equal(h.events[0].type, 'wait.opened')
})

test('a decision card is the wait fact, without writing a second one', () => {
  const h = harness({ pendingDecision: { status: 'open', memberId: 'lead', stage: 0 } })
  const wait = currentWaitOf(h.room)
  assert.equal(wait.kind, 'decision')
  assert.equal(wait.owner, 'lead')
  assert.equal(wait.expectedEvent, 'decision.answer')
  assert.equal(waitsOf(h.room).length, 0)
})

test('from the human side the label says whose answer it is', () => {
  const h = harness({ pendingDecision: { status: 'open', memberId: null } })
  assert.equal(currentWaitOf(h.room).label, '你的决定')
})

test('a wait for a stage that is no longer active is ignored', () => {
  const h = harness()
  openWait({ store: h.store, roomId: 'r1', kind: 'dispatch', stage: 0, owner: 'worker' })
  h.room.stages[0] = { state: 'done' }
  assert.deepEqual(activeWaitsOf(h.room), [])
  assert.equal(currentWaitOf(h.room), null)
})

test('the expected event clears exactly that wait', () => {
  const h = harness()
  openWait({ store: h.store, roomId: 'r1', kind: 'dispatch', stage: 0, owner: 'a' })
  openWait({ store: h.store, roomId: 'r1', kind: 'dispatch', stage: 0, owner: 'b' })
  assert.equal(closeWait({ store: h.store, roomId: 'r1', kind: 'dispatch', stage: 0, owner: 'a' }), true)
  assert.deepEqual(waitsOf(h.room).map(wait => wait.owner), ['b'])
  assert.equal(closeWaitsOfKind({ store: h.store, roomId: 'r1', kind: 'dispatch', stage: 0 }), 1)
  assert.equal(currentWaitOf(h.room), null)
})

test('an overdue wait is reported once, without stopping or retrying', () => {
  const h = harness()
  openWait({ store: h.store, roomId: 'r1', kind: 'review', stage: 0, owner: 'verifier', ttlMs: 1, now: 1_000 })
  const first = sweepOverdueWaits({ store: h.store, roomId: 'r1', room: h.room, now: 2_000 })
  assert.equal(first.length, 1)
  assert.equal(h.events.find(event => event.type === 'wait.overdue') === undefined, false)
  assert.equal(h.messages.length, 1)
  assert.match(h.messages[0].text, /还在等验收员的结论/)
  assert.equal(h.messages[0].meta.kind, 'wait_overdue')
  const second = sweepOverdueWaits({ store: h.store, roomId: 'r1', room: h.room, now: 3_000 })
  assert.deepEqual(second, [])
  assert.equal(h.messages.length, 1, '同一条等待只报一次')
})

test('a wait with no deadline never expires', () => {
  const h = harness()
  openWait({ store: h.store, roomId: 'r1', kind: 'dispatch', stage: 0, owner: 'worker', ttlMs: null, now: 1_000 })
  assert.equal(currentWaitOf(h.room, 99_999).overdue, false)
  assert.deepEqual(sweepOverdueWaits({ store: h.store, roomId: 'r1', room: h.room, now: 99_999 }), [])
})
