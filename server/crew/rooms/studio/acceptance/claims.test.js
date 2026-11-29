import assert from 'node:assert/strict'
import test from 'node:test'
import { claimsOf } from './claims.js'

const stage = { clauseIds: ['c1', 'c2', 'c3'] }
const evidence = (seq, claimed, stageIndex = 0) => ({
  kind: 'evidence',
  seq,
  meta: { stage: stageIndex, claimedOutcomes: claimed },
})

test('claims pair executors with the stage requirements they declared', () => {
  const messages = [evidence(1, ['c1']), evidence(2, ['c2', 'c1'])]
  assert.deepEqual(claimsOf({ messages, stage, stageIndex: 0 }), {
    required: ['c1', 'c2', 'c3'],
    used: true,
    claimed: ['c1', 'c2'],
    unclaimed: ['c3'],
  })
})

test('a claim from before the last rework does not count', () => {
  const messages = [
    evidence(1, ['c1', 'c2', 'c3']),
    { kind: 'rework', seq: 2, meta: { stage: 0 } },
    evidence(3, ['c1']),
  ]
  assert.deepEqual(claimsOf({ messages, stage, stageIndex: 0 }).unclaimed, ['c2', 'c3'])
})

test('evidence from another stage or without claims is ignored', () => {
  const messages = [evidence(1, ['c1', 'c2', 'c3'], 1), evidence(2, [])]
  const result = claimsOf({ messages, stage, stageIndex: 0 })
  assert.equal(result.used, false)
  assert.deepEqual(result.unclaimed, ['c1', 'c2', 'c3'])
})

test('a stage without clauseIds needs no claims', () => {
  assert.deepEqual(claimsOf({ messages: [], stage: {}, stageIndex: 0 }), {
    required: [],
    used: false,
    claimed: [],
    unclaimed: [],
  })
})
