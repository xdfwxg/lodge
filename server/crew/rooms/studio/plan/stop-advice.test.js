import assert from 'node:assert/strict'
import test from 'node:test'
import { stopAdviceReady } from './stop-advice.js'

test('a stop advice waits for in-flight work and an open review', () => {
  assert.equal(stopAdviceReady({}), true)
  assert.equal(stopAdviceReady({ assignments: [{ submittedAt: 1 }, { closedAt: 1, closeReason: 'passed' }] }), true)
  assert.equal(stopAdviceReady({ assignments: [{ sentAt: 1 }] }), false)
  assert.equal(stopAdviceReady({ assignments: [{ sentAt: 1 }] }), false)
  assert.equal(stopAdviceReady({ reviewBusy: true }), false)
})
