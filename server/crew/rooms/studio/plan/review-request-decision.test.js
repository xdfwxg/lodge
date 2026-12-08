import assert from 'node:assert/strict'
import test from 'node:test'
import { decideAcceptanceOutcome, decideClaimNudge, decideReviewRequest, decideReviewerSet, decideReviewRound } from './review-request-decision.js'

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

test('claim and check nudges happen once; after that the verifier judges the work', () => {
  const first = decideClaimNudge({
    room: room(),
    stage: { assignees: ['worker'] },
    stageIndex: 0,
    messages: [],
    unchecked: ['c1'],
    workers: ['worker'],
  })
  assert.equal(first.action, 'nudge')
  assert.equal(first.count, 1)
  // 已经催过一次：同一份结果不再重复催，照常复核——交回的形状替代不了判定。
  const second = decideClaimNudge({
    room: room({ claimNudges: { 0: 1 } }),
    stage: { assignees: ['worker'] },
    stageIndex: 0,
    messages: [],
    unchecked: ['c1'],
    workers: ['worker'],
  })
  assert.equal(second.action, 'none')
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

test('the reviewers of one review round stay fixed on the same evidence', () => {
  // 同一份证据补发：固定组不变，只找还没回报的人；已经通过的票保留。
  const continuing = decideReviewerSet({
    ids: ['v1', 'v2'],
    stored: ['v1', 'v2'],
    reviewEvidenceId: 'e1',
    evidenceId: 'e1',
    verdicts: [{ authorId: 'v1' }],
  })
  assert.deepEqual(continuing.fixed, ['v1', 'v2'])
  assert.deepEqual(continuing.targets, ['v2'])
  assert.equal(continuing.sameEvidence, true)
  // 后来加入的验收员不抬高一拍已经在跑的票数。
  const joined = decideReviewerSet({
    ids: ['v1', 'v2', 'v3'],
    stored: ['v1', 'v2'],
    reviewEvidenceId: 'e1',
    evidenceId: 'e1',
    verdicts: [{ authorId: 'v1' }],
  })
  assert.deepEqual(joined.fixed, ['v1', 'v2'])
  assert.deepEqual(joined.targets, ['v2'])
  // 被移除的验收员不再占这一拍的票。
  const removed = decideReviewerSet({
    ids: ['v2'],
    stored: ['v1', 'v2'],
    reviewEvidenceId: 'e1',
    evidenceId: 'e1',
    verdicts: [{ authorId: 'v1' }],
  })
  assert.deepEqual(removed.fixed, ['v2'])
  assert.deepEqual(removed.targets, ['v2'])
})

test('a new evidence or an explicit recheck starts a fresh reviewer set', () => {
  const nextEvidence = decideReviewerSet({
    ids: ['v1', 'v2'],
    stored: ['v1'],
    reviewEvidenceId: 'e1',
    evidenceId: 'e2',
    verdicts: [{ authorId: 'v1' }],
  })
  assert.deepEqual(nextEvidence.fixed, ['v1', 'v2'])
  assert.deepEqual(nextEvidence.targets, ['v1', 'v2'])
  assert.equal(nextEvidence.sameEvidence, false)
  const recheck = decideReviewerSet({
    ids: ['v1', 'v2'],
    stored: ['v1', 'v2'],
    reviewEvidenceId: 'e1',
    evidenceId: 'e1',
    recheck: true,
    verdicts: [{ authorId: 'v1' }],
  })
  assert.deepEqual(recheck.targets, ['v1', 'v2'])
  assert.equal(recheck.sameEvidence, false)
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
