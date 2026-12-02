import assert from 'node:assert/strict'
import test from 'node:test'
import { deliveryFactsOf } from '../../../acceptance/acceptance.js'
import { proofFactsCheck } from './proof-facts.js'

const evidenceOf = proof => deliveryFactsOf({ evidence: { id: 'e1', meta: { proof, changedFiles: [] } } })
const pendingOf = (proof, extra = {}) => ({
  facts: evidenceOf(proof),
  requireProof: true,
  ...extra,
})
const call = pending => proofFactsCheck({
  pending,
  judgment: { decision: 'pass' },
  proofRejectionOf: () => '交付没有可重跑的证明',
})

test('a proof that never ran rewrites a PASS into the platform rejection', () => {
  const hit = call(pendingOf(null))
  assert.equal(hit.replace.decision, 'reject')
  assert.equal(hit.replace.platformRejected, 'proof')
  assert.equal(hit.replace.reason, '交付没有可重跑的证明')
})

test('a proof that ran red is a hard rejection too', () => {
  const hit = call(pendingOf({ status: 'failed', error: 'entry 退出 1' }))
  assert.equal(hit.replace.decision, 'reject')
})

test('a weak proof does not send the executor into an unfixable rework loop', () => {
  // 弱证明只在签收那一道门看；复核把它当退回会把执行官送进补不动的循环。
  assert.equal(call(pendingOf({ status: 'verified', weak: true })), null)
})
