import assert from 'node:assert/strict'
import test from 'node:test'
import {
  decideAcceptHead,
  decideConflictOutcome,
  decideIntegrateStart,
  decideSettleWorker,
} from './integration-decision.js'

const start = overrides => decideIntegrateStart({
  workStage: true,
  stageState: 'active',
  stageIndex: 0,
  repoPath: '/repo',
  mergeCapable: true,
  ...overrides,
})

test('integration starts only for an active work stage with a mergeable repo', () => {
  assert.deepEqual(start(), { action: 'start' })
  assert.deepEqual(start({ workStage: false }), { action: 'silent', reason: 'not-work-stage' })
  assert.deepEqual(start({ stageState: 'pending' }), { action: 'silent', reason: 'not-active' })
  assert.deepEqual(start({ mergeConflictStage: 0 }), { action: 'silent', reason: 'conflict' })
  assert.deepEqual(start({ repoPath: '' }), { action: 'skip', reason: 'no-repo' })
  assert.deepEqual(start({ mergeCapable: false }), { action: 'skip', reason: 'no-merge' })
})

test('a conflict goes to repair while attempts remain, then to a person', () => {
  assert.deepEqual(decideConflictOutcome({ attempts: 0, repairAvailable: true }), { action: 'repair', attempt: 1 })
  assert.deepEqual(decideConflictOutcome({ attempts: 2, repairAvailable: true }), { action: 'human', attempt: 3 })
  assert.deepEqual(decideConflictOutcome({ attempts: 0, repairAvailable: false }), { action: 'human', attempt: 1 })
})

test('an accepted head skips when it was already reviewed or recorded', () => {
  assert.deepEqual(decideAcceptHead({ head: '' }), { action: 'missing' })
  assert.deepEqual(decideAcceptHead({ head: 'h1', alreadyReviewed: true, hasVerifier: true }), { action: 'skip' })
  assert.deepEqual(decideAcceptHead({ head: 'h1', alreadyAtHead: true }), { action: 'skip' })
  assert.deepEqual(decideAcceptHead({ head: 'h1', hasVerifier: true }), { action: 'evidence', review: true })
  assert.deepEqual(decideAcceptHead({ head: 'h1', hasVerifier: false }), { action: 'evidence', review: false })
})

test('the step integrates only after every dispatched worker settles', () => {
  const assignment = { stageIndex: 2 }
  assert.equal(decideSettleWorker({ assignment, dispatch: null }), null)
  assert.equal(decideSettleWorker({ assignment, dispatch: { pending: ['w2'], workers: ['w1', 'w2'], base: 'b', failed: [] } }), null)
  assert.deepEqual(decideSettleWorker({
    assignment,
    dispatch: { pending: [], workers: ['w1', 'w2'], base: 'b', failed: ['w2'] },
  }), { stageIndex: 2, workers: ['w1', 'w2'], base: 'b', failed: ['w2'] })
})
