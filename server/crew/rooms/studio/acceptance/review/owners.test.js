import assert from 'node:assert/strict'
import test from 'node:test'
import { OWNER, ownerOfFacts, rejectionFactsOf } from './owners.js'

test('every rejection fact has one owner, and the delivery is fixed before the contract', () => {
  assert.equal(ownerOfFacts(rejectionFactsOf({ redAcceptance: true })), OWNER.executor)
  assert.equal(ownerOfFacts(rejectionFactsOf({ judgmentFailed: true })), OWNER.executor)
  assert.equal(ownerOfFacts(rejectionFactsOf({ platformRejected: 'acceptance' })), OWNER.executor)
  assert.equal(ownerOfFacts(rejectionFactsOf({ gapCount: 1 })), OWNER.planner)
  assert.equal(ownerOfFacts(rejectionFactsOf({ platformRejected: 'example' })), OWNER.planner)
  assert.equal(ownerOfFacts(rejectionFactsOf({ relay: 'decision' })), OWNER.planner)
  // 两条同时成立时执行官先动：交付真的对了，再谈契约要不要改。
  assert.equal(ownerOfFacts(rejectionFactsOf({ gapCount: 1, redAcceptance: true })), OWNER.executor)
  assert.equal(ownerOfFacts(rejectionFactsOf({ gapCount: 1, platformRejected: 'example' })), OWNER.planner)
})

test('a platform fault has the platform as its owner and outranks everyone', () => {
  // 平台自己没跑成时，催谁返工都是冤枉人：这张表先认平台。
  assert.equal(ownerOfFacts(rejectionFactsOf({ platformFault: true })), OWNER.platform)
  assert.equal(ownerOfFacts(rejectionFactsOf({ platformFault: true, redAcceptance: true })), OWNER.platform)
  assert.deepEqual(rejectionFactsOf({ platformFault: true }), ['platform-fault'])
})

test('facts are only what actually happened, never a guess', () => {
  assert.deepEqual(rejectionFactsOf({}), [])
  assert.deepEqual(rejectionFactsOf({ redAcceptance: true, judgmentFailed: true }), ['check-red', 'judgment-fail'])
  assert.deepEqual(rejectionFactsOf({ platformRejected: 'example' }), ['example-mismatch'])
  assert.deepEqual(rejectionFactsOf({ platformRejected: 'acceptance' }), ['check-red'])
  assert.deepEqual(rejectionFactsOf({ gapCount: 2, relay: 'decision' }), ['coverage-gap', 'rework-budget'])
})
