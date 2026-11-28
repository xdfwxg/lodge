import assert from 'node:assert/strict'
import test from 'node:test'
import { closureToolsOf, receiptIssueOf } from './turn-receipt.js'

const receipt = over => ({
  closure: { required: true, submitted: false },
  lease: { closure: { mode: 'required', tools: ['submit_work'] } },
  submissions: [],
  ...over,
})

test('each working role closes with its own tools', () => {
  assert.equal(closureToolsOf('executor').includes('submit_work'), true)
  assert.deepEqual(closureToolsOf('verifier'), ['submit_verdict'])
  // 规划师一回合可能以几种方式收口：交方案、给退回决定、问人、叫停。
  const planner = closureToolsOf('planner')
  for (const tool of ['submit_plan', 'submit_decision', 'ask_decision', 'ask_question', 'stop_round']) {
    assert.ok(planner.includes(tool), tool)
  }
  assert.deepEqual(closureToolsOf('participant'), [])
})

test('a matching receipt has no issue, whether or not it submitted', () => {
  assert.equal(receiptIssueOf({ receipt: receipt(), roleKind: 'executor' }), null)
  assert.equal(receiptIssueOf({ receipt: receipt({ closure: { required: true, submitted: true } }), roleKind: 'executor' }), null)
})

test('a missing receipt or closure is a contract issue', () => {
  assert.match(receiptIssueOf({ receipt: undefined, roleKind: 'executor' }), /没有回执/)
  assert.match(receiptIssueOf({ receipt: receipt({ closure: undefined }), roleKind: 'executor' }), /缺少闭环/)
})

test('the lease must ask for the role’s own tools', () => {
  const wrongTool = receipt({ lease: { closure: { mode: 'required', tools: ['submit_plan'] } } })
  assert.match(receiptIssueOf({ receipt: wrongTool, roleKind: 'executor' }), /闭环工具与角色不符/)
  const partial = receipt({ lease: { closure: { mode: 'required', tools: ['submit_work', 'submit_plan'] } } })
  assert.match(receiptIssueOf({ receipt: partial, roleKind: 'planner' }), /租约缺/)
  const notRequired = receipt({ closure: { required: false, submitted: false } })
  assert.match(receiptIssueOf({ receipt: notRequired, roleKind: 'executor' }), /没有要求 submit_work 闭环/)
  // 主持人没有闭环要求，只做结构检查。
  assert.equal(receiptIssueOf({ receipt: receipt(), roleKind: 'participant' }), null)
})
