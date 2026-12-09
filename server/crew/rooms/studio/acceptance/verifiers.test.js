import assert from 'node:assert/strict'
import test from 'node:test'
import { latestReviewTimeout, resultEvidenceFor, reviewState } from './verifiers.js'

const timeout = (ts, stage = 0) => ({
  kind: 'system',
  ts,
  seq: 1,
  meta: { kind: 'review_timeout', stage, verifiers: ['v1'] },
})

test('the latest review timeout is found per stage', () => {
  const messages = [timeout(10), timeout(20), timeout(30, 1)]
  assert.equal(latestReviewTimeout(messages, 0).ts, 20)
  assert.equal(latestReviewTimeout(messages, 1).ts, 30)
  assert.equal(latestReviewTimeout(messages, 2), undefined)
  assert.equal(latestReviewTimeout([], 0), undefined)
})

test('result evidence is found even when the evidence table is behind the messages', () => {
  const room = { demo: false, stages: [{ state: 'active', kind: 'deliverable' }] }
  const messages = [{
    kind: 'evidence',
    authorId: 'system',
    id: 'm1',
    seq: 1,
    meta: { stage: 0, kind: 'result' },
  }]
  assert.equal(resultEvidenceFor(room, [], messages, 0)?.id, 'm1')
})

test('a review round keeps the verifiers it started with when a member is added', () => {
  const members = [
    { id: 'v1', role: 'verifier', roleKind: 'verifier' },
    { id: 'v2', role: 'verifier', roleKind: 'verifier' },
  ]
  const messages = [
    { kind: 'evidence', id: 'e1', seq: 1, meta: { stage: 0, kind: 'result' } },
    { kind: 'verdict', authorId: 'v1', seq: 2, meta: { stage: 0, pass: true, evidenceId: 'e1' } },
  ]
  const pinned = reviewState({
    room: { members, stages: [{ state: 'active', kind: 'deliverable', reviewers: ['v1'] }] },
    messages,
    stageIndex: 0,
  })
  assert.equal(pinned.state, 'pass')
  assert.deepEqual(pinned.missing, [])
  const unpinned = reviewState({
    room: { members, stages: [{ state: 'active', kind: 'deliverable' }] },
    messages,
    stageIndex: 0,
  })
  assert.equal(unpinned.state, 'pending')
  assert.deepEqual(unpinned.missing, ['v2'])
})

test('a verdict belongs to the contract revision it judged', () => {
  const members = [{ id: 'v1', role: 'verifier', roleKind: 'verifier' }]
  const messages = [
    { kind: 'evidence', id: 'e1', seq: 1, meta: { stage: 0, kind: 'result' } },
    { kind: 'verdict', authorId: 'v1', seq: 2, meta: { stage: 0, pass: true, evidenceId: 'e1', contractRevision: 1 } },
  ]
  const current = reviewState({
    room: {
      members,
      plan: { contract: { revision: 2 } },
      stages: [{ state: 'active', kind: 'deliverable', contractRevision: 2 }],
    },
    messages,
    stageIndex: 0,
  })
  // 契约改到第 2 版：第 1 版的通过票不再算数。
  assert.equal(current.state, 'pending')
  assert.deepEqual(current.missing, ['v1'])
})
