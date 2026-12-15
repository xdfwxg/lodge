import assert from 'node:assert/strict'
import test from 'node:test'
import { proofSummaryOf, recordProofReceipts } from './proof-receipts.js'

test('a proof run writes one receipt for its entry and one for each step', () => {
  const events = []
  const store = { appendEvent: (roomId, type, payload) => events.push({ roomId, type, payload }) }
  const receipts = recordProofReceipts({
    store,
    roomId: 'room-1',
    taskContentHash: 'sha256:task',
    deliveryId: 'e-1',
    deliveryRef: 'candidate-1',
    phase: 'self-check',
    artifacts: [{ path: 'src/a.js', bytes: 1, sha256: 'c'.repeat(64) }],
    grant: { backend: 'seatbelt', capabilities: { version: 2 } },
    proof: {
      at: '2026-12-06T01:00:00.000Z',
      entries: [{
        entry: 'node verify.mjs',
        status: 'verified',
        exit: 0,
        durationMs: 20,
        stdoutHash: `sha256:${'a'.repeat(64)}`,
        output: 'ok',
        baseline: 'failed',
      }],
      steps: [
        { run: 'npm test', outcomes: ['c1', 'c2'], status: 'verified', exit: 0, durationMs: 30, stdoutHash: `sha256:${'b'.repeat(64)}`, output: 'green' },
        { run: 'node check.mjs', outcomes: [], status: 'failed', exit: 2, durationMs: 5, output: 'red', timedOut: false },
      ],
    },
  })

  assert.equal(receipts.length, 3)
  assert.equal(events.filter(event => event.type === 'check.receipt').length, 3)
  assert.equal(receipts[0].command, 'node verify.mjs')
  assert.equal(receipts[0].deliveryId, 'e-1')
  assert.equal(receipts[0].phase, 'self-check')
  assert.equal(receipts[0].artifactCount, 1)
  assert.match(receipts[0].artifactSetHash, /^sha256:[0-9a-f]{64}$/)
  assert.equal(receipts[0].deliveryRef, 'candidate-1')
  assert.equal(receipts[0].baselineStatus, 'failed')
  assert.equal(receipts[0].stdoutHash, `sha256:${'a'.repeat(64)}`)
  assert.equal(receipts[0].runtime.backend, 'seatbelt')
  assert.deepEqual(receipts[1].clauseIds, ['c1', 'c2'])
  assert.equal(receipts[1].stdoutHash, `sha256:${'b'.repeat(64)}`)
  assert.equal(receipts[1].status, 'passed')
  assert.equal(receipts[2].status, 'failed')
  assert.equal(receipts[2].exit, 2)
})

test('an unsupported proof leaves one receipt with its kind', () => {
  const events = []
  const receipts = recordProofReceipts({
    store: { appendEvent: (roomId, type, payload) => events.push({ roomId, type, payload }) },
    roomId: 'room-1',
    taskContentHash: 'sha256:task',
    deliveryId: 'e-1',
    phase: 'self-check',
    proof: { status: 'unsupported', kind: 'manual', entry: '', summary: '需要人看' },
  })
  assert.equal(receipts.length, 1)
  assert.equal(receipts[0].status, 'unsupported')
  assert.equal(receipts[0].kind, 'manual')
  assert.match(receipts[0].output, /需要人看/)
})

test('a proof without task identity writes no receipts', () => {
  const events = []
  const receipts = recordProofReceipts({
    store: { appendEvent: (...args) => events.push(args) },
    roomId: 'room-1',
    taskContentHash: null,
    proof: { entries: [{ entry: 'true', status: 'verified' }] },
  })
  assert.deepEqual(receipts, [])
  assert.equal(events.length, 0)
})

test('the proof summary keeps outcome checks as the single source for evidence checks', () => {
  const summary = proofSummaryOf({
    status: 'verified',
    kind: 'command',
    entries: [{ entry: 'true', status: 'verified', exit: 0 }],
    outcomeChecks: [{ outcomeId: 'c1', command: 'node check.mjs', extra: 'drop' }],
  })
  assert.deepEqual(summary.outcomeChecks, [{ outcomeId: 'c1', command: 'node check.mjs' }])
})
