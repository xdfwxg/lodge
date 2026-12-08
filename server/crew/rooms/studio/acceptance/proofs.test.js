import assert from 'node:assert/strict'
import test from 'node:test'
import { CHECK_RED, CHECK_UNRUN, needsVerifierOf, proofBoundOf } from './proofs.js'

// 平台没跑成、真的跑红、跑绿：三档事实只在这份定义里分一次。
test('a check the platform could not run is neither red nor owned by a member', () => {
  for (const status of ['error', 'unsupported']) {
    const item = { status }
    assert.equal(CHECK_UNRUN(item), true)
    assert.equal(CHECK_RED(item), false)
  }
})

test('a check that ran and did not pass is red and belongs to the executor', () => {
  for (const status of ['failed', 'timeout', 'missing']) {
    const item = { status }
    assert.equal(CHECK_UNRUN(item), false)
    assert.equal(CHECK_RED(item), true)
  }
})

test('an unrun check never binds the change either', () => {
  assert.equal(proofBoundOf({ status: 'error' }), false)
  assert.equal(proofBoundOf({ status: 'passed', vacuous: false }), true)
})

test('a contract example always needs the verifier: the platform does not run it', () => {
  // 检查跑绿且绑住了改动，但没有例子：平台判得了。
  assert.equal(needsVerifierOf({ status: 'passed', vacuous: false }), false)
  // 同样的检查带上契约例子：例子是期望不是命令，必须由验收员对照实际输出判。
  assert.equal(needsVerifierOf({
    status: 'passed',
    vacuous: false,
    examples: [{ input: "slugify('a@b')", expect: 'ab' }],
  }), true)
  // 没有结果、跑红、绑不住：都要验收员。
  assert.equal(needsVerifierOf(undefined), true)
  assert.equal(needsVerifierOf({ status: 'failed' }), true)
  assert.equal(needsVerifierOf({ status: 'passed', vacuous: true, mutation: 'survived' }), true)
})
