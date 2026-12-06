import assert from 'node:assert/strict'
import test from 'node:test'
import { proofReceiptViewOf, receiptSummariesOf } from './check-receipts.js'

const event = (over = {}) => ({
  type: 'check.receipt',
  payload: {
    id: 'cr-1',
    taskContentHash: 'sha256:task',
    deliveryId: 'e-1',
    clauseIds: [],
    origin: 'delivered',
    command: 'node verify.mjs',
    status: 'passed',
    exit: 0,
    durationMs: 12,
    stdoutHash: `sha256:${'a'.repeat(64)}`,
    artifactSetHash: `sha256:${'d'.repeat(64)}`,
    artifactCount: 2,
    baselineStatus: 'failed',
    mutationStatus: 'unknown',
    output: 'long output',
    at: 10,
    ...over,
  },
})

test('the delivery only gets receipt summaries, not the full output', () => {
  const [receipt] = receiptSummariesOf([event(), { type: 'task.package', payload: {} }])
  assert.equal(receipt.id, 'cr-1')
  assert.equal(receipt.deliveryId, 'e-1')
  assert.equal(receipt.stdoutHash, `sha256:${'a'.repeat(64)}`)
  assert.equal(receipt.artifactSetHash, `sha256:${'d'.repeat(64)}`)
  assert.equal(receipt.artifactCount, 2)
  assert.equal('output' in receipt, false)
  assert.deepEqual(receiptSummariesOf([
    { ...event(), roundId: 'round-2' },
  ], { roundId: 'round-1' }), [])
})

test('the proof line is derived from the delivery receipts', () => {
  const view = proofReceiptViewOf({
    receipts: receiptSummariesOf([
      event(),
      event({
        id: 'cr-2',
        clauseIds: ['c1'],
        command: 'npm test',
        baselineStatus: 'passed',
      }),
    ]),
    deliveryId: 'e-1',
  })
  assert.equal(view.status, 'verified')
  assert.equal(view.entry, 'node verify.mjs')
  assert.equal(view.weak, false)
  assert.deepEqual(view.receiptIds, ['cr-1', 'cr-2'])
  assert.equal(proofReceiptViewOf({
    receipts: receiptSummariesOf([
      event(),
      event({ id: 'cr-3', clauseIds: ['c1'], command: 'npm test', status: 'failed', exit: 2 }),
    ]),
    deliveryId: 'e-1',
  }).status, 'failed')

  const weak = proofReceiptViewOf({
    receipts: receiptSummariesOf([event({ baselineStatus: 'passed' })]),
    deliveryId: 'e-1',
    behavior: 'change',
  })
  assert.equal(weak.weak, true)
  assert.equal(proofReceiptViewOf({ receipts: [], deliveryId: 'e-1' }), null)
})
