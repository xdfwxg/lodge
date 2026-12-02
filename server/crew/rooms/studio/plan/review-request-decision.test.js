import assert from 'node:assert/strict'
import test from 'node:test'
import { decideAcceptanceOutcome, decideClaimNudge, decideReviewRequest, decideReviewRound } from './review-request-decision.js'

const room = overrides => ({
  id: 'room-1',
  roomType: 'studio',
  state: 'active',
  orchestration: 'pipeline',
  verifiers: ['verifier'],
  members: [{ id: 'verifier', role: 'verifier', roleKind: 'verifier' }],
  stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
  workRound: { id: 'round-1', status: 'active' },
  ...overrides,
})

const evidence = { id: 'e1', authorId: 'worker', meta: { candidate: 'abc', changedFiles: [] } }

test('review request refuses a room with no verifier before any effect', () => {
  const decision = decideReviewRequest({
    room: room({ verifiers: [], members: [] }),
    stageIndex: 0,
    messages: [],
    evidenceLedger: [],
  })
  assert.equal(decision.ok, false)
  assert.match(decision.text, /没有验收员/)
})

test('claim nudge targets the assigned workers and carries the missing facts', () => {
  const decision = decideClaimNudge({
    room: room(),
    stage: { assignees: ['worker'] },
    stageIndex: 0,
    messages: [],
    unchecked: ['c1'],
    workers: ['worker', 'worker-2'],
  })
  assert.equal(decision.action, 'nudge')
  assert.deepEqual(decision.targets, ['worker'])
  assert.deepEqual(decision.unchecked, ['c1'])
})

test('acceptance outcomes are pure: platform stalled, red check, reuse or proceed', () => {
  const stalled = decideAcceptanceOutcome({ acceptance: [{ id: 'c1', status: 'error' }], stageIndex: 0, evidence, messages: [] })
  assert.equal(stalled.action, 'platform-stalled')
  const red = decideAcceptanceOutcome({ acceptance: [{ id: 'c1', status: 'failed' }], stageIndex: 0, evidence, messages: [] })
  assert.equal(red.action, 'red-check')
  const prior = { id: 'v1', kind: 'verdict', meta: { stage: 0, pass: true, evidenceId: 'e1' } }
  const reused = decideAcceptanceOutcome({
    acceptance: [{ id: 'c1', status: 'passed' }],
    reusePass: true,
    stageIndex: 0,
    evidence,
    messages: [prior],
  })
  assert.equal(reused.action, 'reuse')
  assert.equal(reused.prior, prior)
  assert.equal(decideAcceptanceOutcome({ acceptance: [], stageIndex: 0, evidence, messages: [] }).action, 'proceed')
})

test('a review round keeps counts and retry state without a session', () => {
  const outcome = { verdicts: [{ meta: { pass: true } }, { meta: { pass: false } }] }
  const decision = decideReviewRound({
    ids: ['v1', 'v2'],
    outcome,
    stageIndex: 1,
    evidence,
    attempts: [{ verifier: 'v1' }],
    targets: ['v2'],
  })
  assert.equal(decision.alreadyRetried, false)
  assert.equal(decision.nextRound.stage, 1)
  assert.equal(decision.nextRound.passed, 1)
  assert.equal(decision.nextRound.rejects, 1)
  assert.deepEqual(decision.nextRound.attempts, [{ verifier: 'v1' }])
})
