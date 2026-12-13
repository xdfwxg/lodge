import assert from 'node:assert/strict'
import test from 'node:test'
import { OUTCOME_RUNNERS } from './outcome-runners.js'
import { REVIEW_OUTCOME_KINDS, reviewOutcomeOf } from './settlement-routes.js'

const facts = overrides => ({
  standardEditNeedsDecision: false,
  passedWithUncertain: false,
  reachedQuorum: false,
  verifierRejected: true,
  relay: { kind: 'rework' },
  conflicts: [],
  contractRelay: false,
  reworkPending: false,
  contractRelaysUsed: 0,
  lead: 'planner',
  ...overrides,
})

test('the test-change decision outranks pass and rework', () => {
  assert.equal(reviewOutcomeOf(facts({ standardEditNeedsDecision: true, reachedQuorum: true })), 'standard-edit')
  assert.equal(reviewOutcomeOf(facts({ standardEditNeedsDecision: true })), 'standard-edit')
})

test('a pass with uncertain clauses goes to the planner before it counts as a pass', () => {
  assert.equal(reviewOutcomeOf(facts({ passedWithUncertain: true, reachedQuorum: true })), 'uncertain')
})

test('quorum wins before any reject path', () => {
  assert.equal(reviewOutcomeOf(facts({ reachedQuorum: true })), 'pass')
})

test('a settled round with no verifier reject is incomplete, not a rework', () => {
  assert.equal(reviewOutcomeOf(facts({ verifierRejected: false })), 'incomplete')
})

test('the rework budget stops for the person before the planner route', () => {
  assert.equal(reviewOutcomeOf(facts({
    relay: { kind: 'human', reason: 'rework-budget' },
    contractRelay: true,
  })), 'stop-rework-budget')
})

test('a contract issue waits while a rework is already running', () => {
  assert.equal(reviewOutcomeOf(facts({ contractRelay: true, reworkPending: true })), 'defer-rework')
})

test('a contract issue can run out of relays and stop', () => {
  assert.equal(reviewOutcomeOf(facts({ contractRelay: true, contractRelaysUsed: 3 })), 'stop-contract-budget')
})

test('a contract issue with a lead goes to the planner', () => {
  assert.equal(reviewOutcomeOf(facts({ contractRelay: true })), 'contract')
})

test('a failed delivery without a contract issue goes back to the executor', () => {
  assert.equal(reviewOutcomeOf(facts({})), 'rework')
})

test('everything else is left to the planner decision', () => {
  assert.equal(reviewOutcomeOf(facts({ relay: { kind: 'human', reason: 'budget' } })), 'planner-decides')
})

test('every route kind has exactly one runner', () => {
  assert.deepEqual([...OUTCOME_RUNNERS.keys()].sort(), [...REVIEW_OUTCOME_KINDS].sort())
})
