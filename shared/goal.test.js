import assert from 'node:assert/strict'
import test from 'node:test'
import { goalIdOf, goalStatusOf } from './goal.js'
import { GOAL_STATUS } from './states.js'

test('an open round keeps the goal open even after earlier runs delivered', () => {
  assert.equal(goalStatusOf([{ status: 'completed' }, { status: 'active' }]), GOAL_STATUS.open)
  assert.equal(goalStatusOf([{ status: 'completed' }, { status: 'planning' }]), GOAL_STATUS.open)
})

test('a goal is done when the latest runs delivered', () => {
  assert.equal(goalStatusOf([{ status: 'completed' }, { status: 'completed' }]), GOAL_STATUS.done)
})

test('a goal without a delivered round is blocked or cancelled', () => {
  assert.equal(goalStatusOf([{ status: 'failed' }]), GOAL_STATUS.blocked)
  assert.equal(goalStatusOf([{ status: 'rejected' }]), GOAL_STATUS.blocked)
  assert.equal(goalStatusOf([{ status: 'stopped' }]), GOAL_STATUS.blocked)
  assert.equal(goalStatusOf([{ status: 'superseded' }]), GOAL_STATUS.cancelled)
})

test('a goal with no rounds is still open', () => {
  assert.equal(goalStatusOf([]), GOAL_STATUS.open)
  assert.equal(goalStatusOf(null), GOAL_STATUS.open)
})

test('the current goal id prefers the projection, then the round, then the room', () => {
  assert.equal(goalIdOf({ goalState: { id: 'goal-1' }, workRound: { goalId: 'goal-2', id: 'round-1' }, id: 'room-1' }), 'goal-1')
  assert.equal(goalIdOf({ workRound: { goalId: 'goal-2', id: 'round-1' }, id: 'room-1' }), 'goal-2')
  assert.equal(goalIdOf({ workRound: { id: 'round-1' }, id: 'room-1' }), 'round-1')
  assert.equal(goalIdOf({ id: 'room-1' }), 'room-1')
  assert.equal(goalIdOf({}), null)
  assert.equal(goalIdOf(null), null)
})
