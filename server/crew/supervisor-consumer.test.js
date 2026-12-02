import assert from 'node:assert/strict'
import test from 'node:test'
import { applySupervisorFact, clearSupervisorFact, supervisorFactOf } from './supervisor-consumer.js'

const storeOf = room => ({
  updateRoom: (_roomId, mutate) => {
    const result = mutate(room)
    return result === null ? null : room
  },
})

test('a supervisor fact lands on the room without changing its lifecycle', () => {
  const room = { id: 'room-1', state: 'active' }
  const store = storeOf(room)
  applySupervisorFact(store, { kind: 'pause', roomId: 'room-1', turnId: 'turn-1', at: 100, idleFor: 130_000 })
  assert.deepEqual(supervisorFactOf(room), {
    kind: 'pause',
    turnId: 'turn-1',
    at: 100,
    idleFor: 130_000,
  })
  assert.equal(room.state, 'active', 'shadow facts do not stop the room')
})

test('a live heartbeat clears the stale supervisor fact', () => {
  const room = { id: 'room-1', state: 'active', supervisor: { kind: 'pause', turnId: 'turn-1', at: 100 } }
  const store = storeOf(room)
  clearSupervisorFact(store, 'room-1')
  assert.equal(supervisorFactOf(room), null)
  assert.equal(room.state, 'active')
})

test('the same fact is not written twice', () => {
  const room = { id: 'room-1', state: 'active' }
  const store = storeOf(room)
  const fact = { kind: 'nudge', roomId: 'room-1', turnId: 'turn-1', at: 100, idleFor: 120_000 }
  assert.notEqual(applySupervisorFact(store, fact), null)
  assert.equal(applySupervisorFact(store, fact), null)
})
