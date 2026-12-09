import assert from 'node:assert/strict'
import test from 'node:test'
import { withAssignments } from './room.js'

test('the test store routes updateRound to workRound when one exists', () => {
  const room = { id: 'room-1', state: 'active', workRound: { id: 'round-1', waits: [] } }
  const store = withAssignments({
    readRoom: () => room,
    updateRoom: () => room,
  })
  store.updateRound('room-1', current => {
    current.waits = [{ key: 'w' }]
    return { events: [] }
  })
  assert.deepEqual(room.workRound.waits, [{ key: 'w' }])
  assert.equal(room.waits, undefined)
})
