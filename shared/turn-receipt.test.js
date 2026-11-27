import assert from 'node:assert/strict'
import test from 'node:test'
import { closureToolOf, receiptIssueOf } from './turn-receipt.js'

const receipt = over => ({
  closure: { required: true, submitted: false },
  lease: { closure: { mode: 'required', tool: 'submit_work' } },
  submissions: [],
  ...over,
})

test('each working role closes with its own tool', () => {
  assert.equal(closureToolOf('planner'), 'submit_plan')
  assert.equal(closureToolOf('executor'), 'submit_work')
  assert.equal(closureToolOf('verifier'), 'submit_verdict')
  assert.equal(closureToolOf('participant'), '')
})

test('a matching receipt has no issue, whether or not it submitted', () => {
  assert.equal(receiptIssueOf({ receipt: receipt(), roleKind: 'executor' }), null)
  assert.equal(receiptIssueOf({ receipt: receipt({ closure: { required: true, submitted: true } }), roleKind: 'executor' }), null)
})

test('a missing receipt or closure is a contract issue', () => {
  assert.match(receiptIssueOf({ receipt: undefined, roleKind: 'executor' }), /没有回执/)
  assert.match(receiptIssueOf({ receipt: receipt({ closure: undefined }), roleKind: 'executor' }), /缺少闭环/)
})

test('the lease must ask for the role’s own tool', () => {
  const wrongTool = receipt({ lease: { closure: { mode: 'required', tool: 'submit_plan' } } })
  assert.match(receiptIssueOf({ receipt: wrongTool, roleKind: 'executor' }), /闭环工具与角色不符/)
  const notRequired = receipt({ closure: { required: false, submitted: false } })
  assert.match(receiptIssueOf({ receipt: notRequired, roleKind: 'executor' }), /没有要求 submit_work 闭环/)
  // 主持人没有闭环要求，只做结构检查。
  assert.equal(receiptIssueOf({ receipt: receipt(), roleKind: 'participant' }), null)
})
