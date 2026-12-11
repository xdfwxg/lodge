import assert from 'node:assert/strict'
import test from 'node:test'
import { CHECK_RECEIPT_VERSION, checkReceiptOf, checkRuntimeOf, recordCheckReceipt } from './receipt.js'

const task = { taskContentHash: `sha256:${'a'.repeat(64)}` }
const receiptArtifacts = [
  { path: 'src/b.js', bytes: 2, sha256: 'e'.repeat(64) },
  { path: 'src/a.js', bytes: 1, sha256: 'f'.repeat(64) },
]

test('a receipt carries the command, result, output fingerprint and runtime provenance', () => {
  const receipt = checkReceiptOf({
    task,
    deliveryId: 'evidence-1',
    deliveryRef: 'candidate-1',
    check: {
      id: 'c1',
      origin: 'contract',
      command: 'node check.mjs',
      status: 'passed',
      exit: 0,
      durationMs: 42,
      stdoutHash: `sha256:${'b'.repeat(64)}`,
      output: 'ok',
      baseline: 'failed',
      mutation: 'killed',
      vacuous: false,
    },
    grant: {
      backend: 'seatbelt',
      osBuild: '24A335',
      sandbox: 'on',
      policyHash: 'c'.repeat(64),
      capabilities: { checked: true, schema: 1, version: 3, hash: 'd'.repeat(64) },
    },
    artifacts: receiptArtifacts,
    id: 'cr-1',
    at: 99,
  })

  assert.equal(receipt.id, 'cr-1')
  assert.equal(receipt.schemaVersion, CHECK_RECEIPT_VERSION)
  assert.equal(receipt.taskContentHash, task.taskContentHash)
  assert.equal(receipt.deliveryId, 'evidence-1')
  assert.equal(receipt.deliveryRef, 'candidate-1')
  assert.deepEqual(receipt.clauseIds, ['c1'])
  assert.equal(receipt.command, 'node check.mjs')
  assert.equal(receipt.cwd, '.')
  assert.equal(receipt.status, 'passed')
  assert.equal(receipt.stdoutHash, `sha256:${'b'.repeat(64)}`)
  assert.equal(receipt.baselineStatus, 'failed')
  assert.equal(receipt.mutationStatus, 'killed')
  assert.equal(receipt.artifactCount, 2)
  assert.match(receipt.artifactSetHash, /^sha256:[0-9a-f]{64}$/)
  assert.equal(receipt.artifactSetHash, checkReceiptOf({
    task,
    check: { command: 'true', status: 'passed' },
    artifacts: [...receiptArtifacts].reverse(),
  }).artifactSetHash)
  const precomputed = checkReceiptOf({
    task,
    check: { command: 'true', status: 'passed' },
    artifactSetHash: 'sha256:given',
    artifactCount: 5,
  })
  assert.equal(precomputed.artifactSetHash, 'sha256:given')
  assert.equal(precomputed.artifactCount, 5)
  assert.equal(receipt.runtime.backend, 'seatbelt')
  assert.equal(receipt.runtime.capabilities.version, 3)
  assert.equal(receipt.at, 99)
})

test('a missing grant leaves runtime unknown instead of inventing one', () => {
  assert.equal(checkRuntimeOf(null), null)
  const receipt = checkReceiptOf({ task, check: { command: 'true', status: 'missing' } })
  assert.equal(receipt.runtime, null)
  assert.equal(receipt.exit, null)
  assert.equal(receipt.stdoutHash, null)
  assert.equal(receipt.baselineStatus, 'unknown')
  assert.match(
    checkReceiptOf({ task, check: { command: 'true', status: 'passed', stdout: 'ok' } }).stdoutHash,
    /^sha256:[0-9a-f]{64}$/,
  )
})

test('recording writes the receipt once and returns the same id to callers', () => {
  const events = []
  const store = { appendEvent: (roomId, type, payload) => events.push({ roomId, type, payload }) }
  const receipt = recordCheckReceipt({
    store,
    roomId: 'room-1',
    task,
    deliveryId: 'evidence-1',
    check: { id: 'c1', command: 'true', status: 'passed', exit: 0 },
  })

  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'check.receipt')
  assert.equal(events[0].payload.id, receipt.id)
  assert.equal(receipt.deliveryId, 'evidence-1')
})

test('a receipt binds to the stage revision when the caller has one', () => {
  const explicit = checkReceiptOf({
    task,
    contractRevision: 1,
    check: { command: 'true', status: 'passed' },
  })
  assert.equal(explicit.contractRevision, 1)
  // 没有阶段版本时退回任务包里的合同版本。
  const fallback = checkReceiptOf({
    task: { ...task, contract: { revision: 2 } },
    check: { command: 'true', status: 'passed' },
  })
  assert.equal(fallback.contractRevision, 2)
})
