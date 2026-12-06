import assert from 'node:assert/strict'
import test from 'node:test'
import { assignmentDigest, beatOf, decideHandoffDelivery } from './handoff-decision.js'

const existing = overrides => ({
  id: 'a1',
  sentAt: 1,
  ...overrides,
})

test('the same beat keeps the same identity; a fresh beat always changes it', () => {
  const base = { roomId: 'r', index: 0, from: 'lead', to: 'worker', reason: 'dispatch' }
  assert.equal(
    assignmentDigest({ ...base, beat: 'message:1' }),
    assignmentDigest({ ...base, beat: 'message:1' }),
  )
  assert.notEqual(assignmentDigest({ ...base, beat: 'fresh:a' }), assignmentDigest({ ...base, beat: 'fresh:b' }))
  assert.throws(() => beatOf({ reason: 'x' }), /beat 要指认一件事/)
})

test('a beat owns the identity; a retry with a new parent is the same handoff', () => {
  const rework = {
    roomId: 'r', index: 0, from: 'lead', to: 'worker', reason: 'rework', rework: true, beat: 'message:m1',
  }
  assert.equal(
    assignmentDigest({ ...rework, parentAssignmentId: 'a1' }),
    assignmentDigest({ ...rework, parentAssignmentId: 'a2' }),
  )
  // 没有 beat 的首次派发仍用 parent 区分不同的旧交接。
  const dispatch = { roomId: 'r', index: 0, from: 'lead', to: 'worker', reason: 'dispatch' }
  assert.notEqual(
    assignmentDigest({ ...dispatch, parentAssignmentId: 'a1' }),
    assignmentDigest({ ...dispatch, parentAssignmentId: 'a2' }),
  )
})

test('live and settled handoffs dedupe; a work failure creates a new beat', () => {
  assert.equal(decideHandoffDelivery({ existing: existing(), phase: 'submitted' }).action, 'dedupe')
  assert.equal(decideHandoffDelivery({ existing: existing(), phase: 'closed', closeReason: 'passed' }).action, 'dedupe')
  const failed = decideHandoffDelivery({ existing: existing({ sentAt: 1 }), phase: 'closed', closeReason: 'failed' })
  assert.equal(failed.action, 'create')
  assert.equal(failed.created, true)
})

test('only a delivery failure reuses the same assignment', () => {
  const retry = decideHandoffDelivery({
    existing: existing({ sentAt: null, deliveryFailedAt: 10 }),
    phase: 'open',
    closeReason: null,
  })
  assert.equal(retry.action, 'reuse')
  assert.equal(retry.created, false)
  assert.equal(retry.deliveryRetry, true)
})
