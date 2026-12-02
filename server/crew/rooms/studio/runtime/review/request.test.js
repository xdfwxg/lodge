import assert from 'node:assert/strict'
import test from 'node:test'
import { reviewBeatOf } from './request.js'

test('a review handoff keeps the same identity across a restart, and a retry is a new beat', () => {
  const first = reviewBeatOf({ evidenceId: 'ev-1', verifier: 'v1' })
  const again = reviewBeatOf({ evidenceId: 'ev-1', verifier: 'v1' })
  assert.deepEqual(first, again, '同一份证据、同一位验收员：重启后重发是同一拍')
  const retry = reviewBeatOf({ evidenceId: 'ev-1', verifier: 'v1', retried: true })
  assert.notDeepEqual(retry, first, '平台自动重发一次是新的一拍')
  assert.notDeepEqual(reviewBeatOf({ evidenceId: 'ev-2', verifier: 'v1' }), first)
  assert.notDeepEqual(reviewBeatOf({ evidenceId: 'ev-1', verifier: 'v2' }), first)
  // 契约改过之后按新标准再复核是另一次交接：不能被当成重复的接力吞掉。
  const amended = reviewBeatOf({ evidenceId: 'ev-1', verifier: 'v1', amendedAt: 1700000000000 })
  assert.notDeepEqual(amended, first)
  assert.notDeepEqual(
    amended,
    reviewBeatOf({ evidenceId: 'ev-1', verifier: 'v1', amendedAt: 1700000000001 }),
  )
})
