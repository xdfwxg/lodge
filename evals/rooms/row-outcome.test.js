import assert from 'node:assert/strict'
import test from 'node:test'
import { rowOutcome, stopKeyOf } from './row-outcome.mjs'

test('the ruler does not pass a delivered room whose verdict rejected it', () => {
  assert.deepEqual(rowOutcome({ delivered: true, verdict: false, checkPasses: true }), { accepted: false, pass: false })
})

test('the ruler does not pass a room whose independent check failed', () => {
  assert.deepEqual(rowOutcome({ delivered: true, verdict: true, checkPasses: false }), { accepted: true, pass: false })
})

test('no verdict and no delivery are both failures, never vacuous passes', () => {
  assert.equal(rowOutcome({ delivered: true, verdict: null, checkPasses: true }).pass, false)
  assert.equal(rowOutcome({ delivered: false, verdict: true, checkPasses: true }).pass, false)
  assert.deepEqual(rowOutcome({ delivered: true, verdict: true, checkPasses: true }), { accepted: true, pass: true })
})

test('a stop signal is keyed by kind and stage, so a transient signal cannot look stable', () => {
  assert.equal(stopKeyOf(null), null)
  assert.equal(stopKeyOf({ kind: 'stalled', stage: 1 }), 'stalled:1')
  // 同一间房、同一个阶段里的两种停因不是同一个信号。
  assert.notEqual(stopKeyOf({ kind: 'rework', stage: 1 }), stopKeyOf({ kind: 'stalled', stage: 1 }))
  // 退回到下一步不是“同一个停因还在”。
  assert.notEqual(stopKeyOf({ kind: 'stalled', stage: 1 }), stopKeyOf({ kind: 'stalled', stage: 2 }))
})
