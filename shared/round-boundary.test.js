import assert from 'node:assert/strict'
import test from 'node:test'
import { boundaryOf, boundaryStepsOf, sandboxFactsOf, unsupportedGapsOf } from './round-boundary.js'

const plan = {
  stages: [
    { title: '实现', packages: [{ title: '导出', files: ['src/a.js', 'src/b.js'] }, { title: '样式', files: ['src/a.js'] }] },
    { title: '写说明', packages: [{ title: '说明', files: ['README.md'] }] },
    { title: '只看', packages: [] },
  ],
}

test('the boundary lists exactly the files the plan lets each step write', () => {
  assert.deepEqual(boundaryStepsOf(plan), [
    { index: 0, title: '实现', files: ['src/a.js', 'src/b.js'] },
    { index: 1, title: '写说明', files: ['README.md'] },
    { index: 2, title: '只看', files: [] },
  ])
  assert.deepEqual(boundaryStepsOf(null), [])
  assert.deepEqual(boundaryStepsOf({ stages: [{ title: '实现', packages: 'x' }] }), [{ index: 0, title: '实现', files: [] }])
})

const report = backend => ({
  backend,
  profiles: {
    strict: { gaps: [{ id: 'strict-read-isolation', label: '严格档读隔离', hard: true, state: 'unsupported', reasons: [] }] },
    standard: { gaps: [] },
  },
})

test('a report from another backend is treated as unchecked', () => {
  assert.equal(sandboxFactsOf({ capabilities: report('mxc'), backend: 'seatbelt' }).checked, false)
  assert.deepEqual(sandboxFactsOf({ capabilities: report('mxc'), backend: 'seatbelt' }).gaps, [])
  assert.equal(sandboxFactsOf({ capabilities: report('seatbelt'), backend: 'seatbelt' }).checked, true)
  assert.equal(sandboxFactsOf({ capabilities: report('seatbelt'), backend: 'seatbelt' }).gaps.length, 1)
})

test('without a report or a backend the machine counts as unchecked, not as safe', () => {
  assert.deepEqual(sandboxFactsOf({ capabilities: null, backend: 'seatbelt' }), {
    checked: false, backend: 'seatbelt', profile: 'strict', gaps: [],
  })
  assert.equal(sandboxFactsOf({ capabilities: report('seatbelt'), backend: null }).checked, false)
})

test('the boundary states what this round can touch and carries the machine facts', () => {
  const facts = sandboxFactsOf({ capabilities: report('seatbelt'), backend: 'seatbelt' })
  const boundary = boundaryOf({ plan, room: { policy: { network: 'model' } }, facts })
  assert.deepEqual(boundary.steps.map(step => step.files), [['src/a.js', 'src/b.js'], ['README.md'], []])
  assert.equal(boundary.reads, 'repo')
  assert.equal(boundary.network, 'model')
  assert.equal(boundary.checked, true)
  assert.equal(boundary.profile, 'strict')
  assert.equal(boundary.gaps.length, 1)
  // 没声明策略的房间走保守默认：模型 + 允许的网站。
  assert.equal(boundaryOf({ plan, room: {}, facts }).network, 'proxy')
})

test('only hard guarantees the machine clearly cannot keep block the plan', () => {
  const boundary = boundaryOf({ plan, room: {}, facts: sandboxFactsOf({ capabilities: report('seatbelt'), backend: 'seatbelt' }) })
  assert.deepEqual(unsupportedGapsOf(boundary).map(gap => gap.id), ['strict-read-isolation'])
  assert.deepEqual(unsupportedGapsOf({ gaps: [{ id: 'x', state: 'degraded', hard: true }] }), [])
  assert.deepEqual(unsupportedGapsOf({ gaps: [{ id: 'x', state: 'unsupported', hard: false }] }), [])
  assert.deepEqual(unsupportedGapsOf(null), [])
})
