import assert from 'node:assert/strict'
import test from 'node:test'
import { outcomeProofGaps } from './outcomes.js'

const room = overrides => ({
  plan: {
    contract: {
      outcomes: [
        { id: 'c1', statement: '文件存在' },
        { id: 'c2', statement: '检查退 0' },
      ],
    },
  },
  stages: [
    { clauseIds: ['c1'], state: 'passed' },
    { clauseIds: ['c2'], state: 'active' },
  ],
  ...overrides,
})

const evidence = (stage, status) => ({
  kind: 'evidence',
  meta: { kind: 'result', stage, proof: { status } },
})

test('every outcome needs a verified proof in the stage that owns it', () => {
  const gaps = outcomeProofGaps({
    room: room(),
    messages: [evidence(0, 'verified'), evidence(1, 'failed')],
  })
  assert.deepEqual(gaps.map(item => [item.id, item.stage, item.status]), [['c2', 1, 'failed']])
})

test('a missing proof or a weak one is a gap, not a pass', () => {
  const gaps = outcomeProofGaps({
    room: room(),
    messages: [evidence(0, 'weak'), evidence(1, 'missing')],
  })
  assert.deepEqual(gaps.map(item => item.status), ['weak', 'missing'])
})

test('an outcome nobody owns is a gap too', () => {
  const gaps = outcomeProofGaps({
    room: room({ stages: [{ clauseIds: ['c1'] }] }),
    messages: [evidence(0, 'verified')],
  })
  assert.deepEqual(gaps.map(item => [item.id, item.status]), [['c2', 'no-stage']])
})

test('a room without a contract has nothing to reconcile', () => {
  assert.deepEqual(outcomeProofGaps({ room: { stages: [] }, messages: [] }), [])
})

test('judgment outcomes are not required to carry a machine proof', () => {
  const judgmentRoom = room({
    plan: {
      contract: {
        outcomes: [
          { id: 'c1', statement: '文件存在', acceptance: { kind: 'evidence' } },
          { id: 'c2', statement: '画面好看', acceptance: { kind: 'judgment', visual: true, why: '人看' } },
        ],
      },
    },
    stages: [{ clauseIds: ['c1', 'c2'], state: 'active' }],
  })
  const gaps = outcomeProofGaps({
    room: judgmentRoom,
    messages: [evidence(0, 'verified')],
  })
  assert.deepEqual(gaps, [])
})
