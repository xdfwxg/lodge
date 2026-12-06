import assert from 'node:assert/strict'
import test from 'node:test'
import { assignmentHashOf } from './assignment-hash.js'

const taskContentHash = `sha256:${'a'.repeat(64)}`

test('the same task and the same assignment share one hash', () => {
  const first = assignmentHashOf({
    taskContentHash,
    memberId: 'worker',
    workPackage: { title: '导出', files: ['src/export.js'], clauseIds: ['c1'] },
    reason: 'dispatch',
  })
  const second = assignmentHashOf({
    taskContentHash,
    memberId: 'worker',
    workPackage: { clauseIds: ['c1'], files: ['src/export.js'], title: '导出' },
    reason: 'dispatch',
  })
  assert.match(first, /^sha256:[0-9a-f]{64}$/)
  assert.equal(first, second)
})

test('a different member, work package or reason is a different assignment', () => {
  const base = {
    taskContentHash,
    memberId: 'worker',
    workPackage: { title: '导出' },
    reason: 'dispatch',
  }
  const hash = assignmentHashOf(base)
  assert.notEqual(hash, assignmentHashOf({ ...base, memberId: 'worker-2' }))
  assert.notEqual(hash, assignmentHashOf({ ...base, workPackage: { title: '发布' } }))
  assert.notEqual(hash, assignmentHashOf({ ...base, reason: 'rework' }))
})

test('without task content there is no assignment identity', () => {
  assert.equal(assignmentHashOf({ memberId: 'worker' }), null)
  assert.equal(assignmentHashOf({ taskContentHash: '' }), null)
})
