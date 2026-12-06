import assert from 'node:assert/strict'
import test from 'node:test'
import { goalStatusOf } from './goal.js'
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
