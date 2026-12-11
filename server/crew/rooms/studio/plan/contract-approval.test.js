import assert from 'node:assert/strict'
import test from 'node:test'
import { contractApprovalRequiredOf, contractApprovalTextOf } from './contract-approval.js'

const stage = (files, extra = {}) => ({
  title: '实现',
  clauseIds: ['c1'],
  packages: [{ title: '全部', files, clauseIds: ['c1'] }],
  ...extra,
})

const contractOf = acceptance => ({ outcomes: [{ id: 'c1', statement: '导出可用', acceptance }] })

test('an ordinary contract on ordinary files does not need a person', () => {
  const risk = contractApprovalRequiredOf({
    contract: contractOf({ kind: 'evidence', examples: [{ input: 'node check.mjs', expect: 'ok' }] }),
    stages: [stage(['src/export.js'])],
  })
  assert.equal(risk.required, false)
  assert.deepEqual(risk.reasons, [])
})

test('a contract that touches a protected file needs a person', () => {
  const risk = contractApprovalRequiredOf({
    contract: contractOf({ kind: 'evidence', examples: [{ input: 'node check.mjs', expect: 'ok' }] }),
    stages: [stage(['package.json'])],
  })
  assert.equal(risk.required, true)
  assert.match(risk.reasons.join('；'), /受保护文件/)
  assert.match(contractApprovalTextOf(risk.reasons), /需要你确认/)
})

test('parallel packages are an execution risk, not a contract risk', () => {
  // 并行改文件由两位验收员挡住；合同本身不需要人先看一遍。
  const risk = contractApprovalRequiredOf({
    contract: contractOf({ kind: 'evidence', examples: [{ input: 'node check.mjs', expect: 'ok' }] }),
    stages: [{
      title: '实现',
      clauseIds: ['c1'],
      packages: [
        { title: '甲', files: ['src/a.js'], clauseIds: ['c1'] },
        { title: '乙', files: ['src/b.js'], clauseIds: ['c1'] },
      ],
    }],
  })
  assert.equal(risk.required, false)
})

test('a requirement only a person can judge needs a person to approve the contract', () => {
  const risk = contractApprovalRequiredOf({
    contract: contractOf({ kind: 'judgment', why: '画面像不像' }),
    stages: [stage(['src/export.js'])],
  })
  assert.equal(risk.required, true)
  assert.match(risk.reasons.join('；'), /只能由人判断/)
})
