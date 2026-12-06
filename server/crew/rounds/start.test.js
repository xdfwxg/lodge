import assert from 'node:assert/strict'
import test from 'node:test'
import { inheritedGoalId } from './start.js'

const store = {
  goals: {
    readGoal: (id, roomId) => (
      id === 'goal-1' && roomId === 'room-1' ? { id, roomId } : null
    ),
  },
}

test('a round can only inherit a goal that already belongs to its room', () => {
  assert.equal(inheritedGoalId({ store, roomId: 'room-1', requested: 'goal-1' }), 'goal-1')
  assert.equal(inheritedGoalId({ store, roomId: 'room-2', requested: 'goal-1' }), null)
  assert.equal(inheritedGoalId({ store, roomId: 'room-1', requested: 'goal-other' }), null)
})

test('a missing or malformed goal id falls back to a new goal', () => {
  assert.equal(inheritedGoalId({ store, roomId: 'room-1', requested: '' }), null)
  assert.equal(inheritedGoalId({ store, roomId: 'room-1', requested: null }), null)
  assert.equal(inheritedGoalId({ store, roomId: 'room-1', requested: 42 }), null)
  assert.equal(inheritedGoalId({ store: {}, roomId: 'room-1', requested: 'goal-1' }), null)
})
