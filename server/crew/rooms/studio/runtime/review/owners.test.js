import assert from 'node:assert/strict'
import test from 'node:test'
import { OWNER, ownerOfFacts, rejectionFactsOf } from './owners.js'

test('every rejection fact has one owner, and the delivery is fixed before the contract', () => {
  assert.equal(ownerOfFacts(rejectionFactsOf({ redAcceptance: true })), OWNER.executor)
  assert.equal(ownerOfFacts(rejectionFactsOf({ judgmentFailed: true })), OWNER.executor)
  assert.equal(ownerOfFacts(rejectionFactsOf({ platformRejected: 'acceptance' })), OWNER.executor)
  assert.equal(ownerOfFacts(rejectionFactsOf({ gapCount: 1 })), OWNER.planner)
  assert.equal(ownerOfFacts(rejectionFactsOf({ platformRejected: 'visual' })), OWNER.executor)
  assert.equal(ownerOfFacts(rejectionFactsOf({ relay: 'decision' })), OWNER.planner)
  // 两条同时成立时执行官先动：交付真的对了，再谈契约要不要改。
  assert.equal(ownerOfFacts(rejectionFactsOf({ gapCount: 1, redAcceptance: true })), OWNER.executor)
  assert.equal(ownerOfFacts(rejectionFactsOf({ gapCount: 1, platformRejected: 'visual' })), OWNER.executor)
})

test('a contract conflict outranks a red delivery check', () => {
  // 两条要求互斥时，红检查是矛盾的表现：执行官再改也满足不了两条，先让规划师改契约。
  assert.equal(ownerOfFacts(rejectionFactsOf({ conflictCount: 1 })), OWNER.planner)
  assert.equal(ownerOfFacts(rejectionFactsOf({ conflictCount: 1, redAcceptance: true })), OWNER.planner)
  assert.equal(ownerOfFacts(rejectionFactsOf({ conflictCount: 1, judgmentFailed: true })), OWNER.planner)
  // 平台没跑成仍然先按平台处理。
  assert.equal(ownerOfFacts(rejectionFactsOf({ conflictCount: 1, platformFault: true })), OWNER.platform)
  assert.deepEqual(rejectionFactsOf({ conflictCount: 2, gapCount: 1 }), ['coverage-gap', 'contract-conflict'])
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
  assert.deepEqual(rejectionFactsOf({ platformRejected: 'visual' }), ['visual-blank'])
  assert.deepEqual(rejectionFactsOf({ platformRejected: 'acceptance' }), ['check-red'])
  assert.deepEqual(rejectionFactsOf({ gapCount: 2, relay: 'decision' }), ['coverage-gap', 'rework-budget'])
})
