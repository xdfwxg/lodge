import assert from 'node:assert/strict'
import test from 'node:test'
import { outcomeProofsCheck } from './outcome-proofs.js'
import { FINAL_TITLE } from '../../../plan/stage-plan.js'

const room = () => ({
  plan: {
    contract: {
      outcomes: [
        { id: 'c1', statement: '文件存在' },
        { id: 'c2', statement: '检查退 0' },
      ],
    },
  },
  stages: [
    { title: '实现 A', kind: 'deliverable', clauseIds: ['c1'], state: 'passed' },
    { title: '实现 B', kind: 'deliverable', clauseIds: ['c2'], state: 'active' },
    { title: FINAL_TITLE, kind: 'decision', state: 'pending' },
  ],
})

const evidence = (stage, status) => ({ kind: 'evidence', meta: { kind: 'result', stage, proof: { status } } })
const store = messages => ({ readMessages: () => messages })
const base = { pending: { stage: 1 }, judgment: { decision: 'pass' }, room: room() }

test('a pass at the last work stage is turned into a reject when the goal has no verified proofs', () => {
  const hit = outcomeProofsCheck({
    ...base,
    pending: { stage: 1 },
    store: store([evidence(0, 'verified'), evidence(1, 'missing')]),
    roomId: 'room-1',
  })
  assert.equal(hit?.replace?.decision, 'reject')
  assert.equal(hit?.replace?.platformRejected, 'outcome-proofs')
  assert.match(hit?.replace?.reason, /第 2 步 c2（missing）/)
})

test('nothing to reconcile when every outcome has a verified proof', () => {
  const hit = outcomeProofsCheck({
    ...base,
    pending: { stage: 1 },
    store: store([evidence(0, 'verified'), evidence(1, 'verified')]),
    roomId: 'room-1',
  })
  assert.equal(hit, null)
})

test('an earlier stage is not the closing gate', () => {
  const hit = outcomeProofsCheck({
    ...base,
    pending: { stage: 0 },
    store: store([evidence(0, 'verified')]),
    roomId: 'room-1',
  })
  assert.equal(hit, null, 'the closing reconciliation runs only at the last work stage')
})

test('a reject stays a reject', () => {
  const hit = outcomeProofsCheck({
    ...base,
    pending: { stage: 1 },
    judgment: { decision: 'reject' },
    store: store([]),
    roomId: 'room-1',
  })
  assert.equal(hit, null)
})
