import assert from 'node:assert/strict'
import test from 'node:test'
import { acceptanceResidualOf } from './acceptance-residual.js'

test('acceptance residual separates machine checks from what a person must judge', () => {
  const result = acceptanceResidualOf({
    outcomes: [
      { id: 'c1', statement: '按钮能点', acceptance: { kind: 'evidence', examples: [{ input: 'x', expect: 'y' }] } },
      { id: 'c2', statement: '文案读起来像人话', acceptance: { kind: 'judgment', why: '没有可执行的判断' } },
      { id: 'c3', statement: '旧要求', acceptance: {} },
    ],
  })
  assert.equal(result.total, 3)
  assert.equal(result.machine, 1)
  assert.equal(result.judgment, 1)
  assert.equal(result.unclassified, 1)
  assert.deepEqual(result.residual, [{ id: 'c2', statement: '文案读起来像人话', why: '没有可执行的判断' }])
})

test('a contract with no outcomes has no residual', () => {
  assert.deepEqual(acceptanceResidualOf(null), { total: 0, machine: 0, judgment: 0, unclassified: 0, residual: [] })
})
