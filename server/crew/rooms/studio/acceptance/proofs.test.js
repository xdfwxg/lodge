import assert from 'node:assert/strict'
import test from 'node:test'
import { CHECK_RED, CHECK_UNRUN, EXAMPLE_RED, proofBoundOf, proofOwnerOf, proofRedOf } from './proofs.js'

// 平台没跑成、真的跑红、跑绿：三档事实只在这份定义里分一次。
test('a check the platform could not run is neither red nor owned by a member', () => {
  for (const status of ['error', 'unsupported']) {
    const item = { status }
    assert.equal(CHECK_UNRUN(item), true)
    assert.equal(CHECK_RED(item), false)
    assert.equal(proofRedOf(item), false)
    assert.equal(proofOwnerOf(item), null)
  }
})

test('a check that ran and did not pass is red and belongs to the executor', () => {
  for (const status of ['failed', 'timeout', 'missing']) {
    const item = { status }
    assert.equal(CHECK_UNRUN(item), false)
    assert.equal(CHECK_RED(item), true)
    assert.equal(proofOwnerOf(item), 'executor')
  }
})

test('an unrun check never binds the change either', () => {
  assert.equal(proofBoundOf({ status: 'error' }), false)
  assert.equal(proofBoundOf({ status: 'passed', vacuous: false }), true)
  assert.equal(proofBoundOf({ status: 'passed', exampleProbe: { status: 'mismatched' } }), false)
  assert.equal(EXAMPLE_RED({ exampleProbe: { status: 'unrunnable' } }), false)
})
