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

test('the report handed in is the base contract: present means checked', () => {
  // 基座 health 只交出这一后端的报告或 null；这里不再重复判后端。
  assert.equal(sandboxFactsOf({ capabilities: report('seatbelt'), backend: 'seatbelt' }).checked, true)
  assert.equal(sandboxFactsOf({ capabilities: report('seatbelt'), backend: 'seatbelt' }).gaps.length, 1)
  assert.equal(sandboxFactsOf({ capabilities: report('mxc'), backend: 'seatbelt' }).checked, true)
})

test('the profile comes from the platform default, so a Windows report is read as standard', () => {
  const facts = sandboxFactsOf({ capabilities: report('windows'), backend: 'windows', profile: 'standard' })
  assert.equal(facts.profile, 'standard')
  assert.deepEqual(facts.gaps, [])
  const boundary = boundaryOf({ plan, room: {}, facts })
  assert.equal(boundary.profile, 'standard')
  assert.deepEqual(unsupportedGapsOf(boundary), [])
})

test('without a report the machine counts as unchecked, not as safe', () => {
  assert.deepEqual(sandboxFactsOf({ capabilities: null, backend: 'seatbelt' }), {
    checked: false, backend: 'seatbelt', profile: 'strict', gaps: [],
  })
  assert.equal(sandboxFactsOf({}).checked, false)
})

test('the boundary states what this round can touch and carries the machine facts', () => {
  const facts = sandboxFactsOf({ capabilities: report('seatbelt'), backend: 'seatbelt' })
  const boundary = boundaryOf({ plan, room: { policy: { network: 'model' } }, facts })
  // 有工作包的步骤都随交付写证明清单；没有包的决策步骤不写文件。
  assert.deepEqual(boundary.steps.map(step => step.files), [
    ['src/a.js', 'src/b.js'],
    ['README.md'],
    [],
  ])
  assert.equal(boundary.reads, 'repo')
  assert.equal(boundary.network, 'model')
  // 只连模型的房间没有额外网站。
  assert.deepEqual(boundary.sites, [])
  assert.equal(boundary.checked, true)
  assert.equal(boundary.profile, 'strict')
  assert.equal(boundary.gaps.length, 1)
  // 没声明策略的房间走保守默认：模型 + 允许的网站（平台维护的开发网站清单）。
  const fallback = boundaryOf({ plan, room: {}, facts })
  assert.equal(fallback.network, 'proxy')
  assert.ok(fallback.sites.includes('registry.npmjs.org'))
  assert.ok(fallback.sites.includes('github.com'))
  // 房间改过的边界：网站进清单，理由进历史。
  const amended = boundaryOf({
    plan,
    room: { policy: { network: 'proxy' }, egressSites: ['docs.example.com'], egressAmendments: [{ host: 'docs.example.com', reason: '要查 API', at: 7 }] },
    facts,
  })
  assert.ok(amended.sites.includes('docs.example.com'))
  assert.deepEqual(amended.amendments, [{ host: 'docs.example.com', reason: '要查 API', at: 7 }])
})

test('only hard guarantees the machine clearly cannot keep block the plan', () => {
  const boundary = boundaryOf({ plan, room: {}, facts: sandboxFactsOf({ capabilities: report('seatbelt'), backend: 'seatbelt' }) })
  assert.deepEqual(unsupportedGapsOf(boundary).map(gap => gap.id), ['strict-read-isolation'])
  assert.deepEqual(unsupportedGapsOf({ gaps: [{ id: 'x', state: 'degraded', hard: true }] }), [])
  assert.deepEqual(unsupportedGapsOf({ gaps: [{ id: 'x', state: 'unsupported', hard: false }] }), [])
  assert.deepEqual(unsupportedGapsOf(null), [])
})
