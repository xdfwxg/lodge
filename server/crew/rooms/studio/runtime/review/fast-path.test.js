import assert from 'node:assert/strict'
import test from 'node:test'
import { fastPathOf } from './fast-path.js'

const room = (over = {}) => ({
  workRound: { id: 'round-1', highRisk: false },
  plan: {
    contract: {
      revision: 1,
      outcomes: [
        { id: 'c1', statement: '导出可用', acceptance: { kind: 'evidence', examples: [{ input: '点导出', expect: '下载 CSV' }] } },
      ],
    },
  },
  ...over,
})

const stage = (over = {}) => ({
  title: '实现',
  clauseIds: ['c1'],
  packages: [{ title: '导出', files: ['src/export.js'], clauseIds: ['c1'] }],
  ...over,
})

const acceptance = [{ id: 'c1', status: 'passed', vacuous: false, mutation: 'killed' }]
const machine = [{ stage: 0, clauseId: 'c1', depth: 'machine', state: 'verified' }]

const fast = over => fastPathOf({
  room: room(),
  stage: stage(),
  obligations: machine,
  acceptance,
  changedFiles: ['src/export.js'],
  diff: '',
  unchecked: [],
  ...over,
})

test('a small delivery whose obligations are all machine-depth skips the verifier turn', () => {
  assert.equal(fast().ok, true)
})

test('a semantic, visual or high-risk obligation keeps the verifier', () => {
  assert.equal(fast({ obligations: [{ clauseId: 'c1', depth: 'review', state: 'open' }] }).reason, 'not-machine')
  assert.equal(fast({ obligations: [{ clauseId: 'c1', depth: 'human', state: 'open' }] }).reason, 'not-machine')
  assert.equal(fast({ obligations: [] }).reason, 'no-ledger')
})

test('a high-risk step keeps the verifier', () => {
  const risky = room({ workRound: { id: 'round-1', highRisk: true } })
  assert.equal(fast({ room: risky }).reason, 'high-risk')
})

test('protected files, changed tests, or files outside the plan keep the verifier', () => {
  assert.equal(fast({ changedFiles: ['package.json'] }).reason, 'protected')
  assert.equal(fast({ changedFiles: ['test/export.test.js'] }).reason, 'tests')
  assert.equal(fast({ changedFiles: ['src/other.js'] }).reason, 'outside')
})

test('a weak or missing check keeps the verifier', () => {
  assert.equal(fast({ acceptance: [] }).reason, 'no-check')
  assert.equal(fast({ acceptance: [{ id: 'c1', status: 'failed' }] }).reason, 'check-not-green')
  assert.equal(fast({ acceptance: [{ id: 'c1', status: 'passed', vacuous: true, mutation: 'survived' }] }).reason, 'check-not-green')
  assert.equal(fast({ unchecked: ['c1'] }).reason, 'unchecked')
})
