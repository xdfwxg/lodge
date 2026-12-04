import assert from 'node:assert/strict'
import test from 'node:test'
import { invariantViolations, projectionDrift, studioFindings } from './state-guard.js'

const room = (over = {}) => ({
  roomType: 'studio',
  status: 'active',
  plan: { stages: [{ title: '实现' }] },
  stages: [{ title: '目标对齐', kind: 'decision', state: 'passed' }, { title: '实现', kind: 'deliverable', state: 'active' }],
  members: [{ id: 'lead', role: 'lead' }, { id: 'worker', role: 'worker' }],
  workspace: { capabilities: {} },
  ...over,
})

test('a healthy round has no structural violations', () => {
  assert.deepEqual(invariantViolations(room()), [])
})

test('two active stages are refused by the invariant', () => {
  const stages = [
    { title: '实现', kind: 'deliverable', state: 'active' },
    { title: '验收', kind: 'deliverable', state: 'active' },
  ]
  assert.match(invariantViolations(room({ stages })).join('；'), /多个进行中/)
})

test('a terminal round may not keep an active stage', () => {
  const stages = [{ title: '实现', kind: 'deliverable', state: 'active' }]
  assert.match(invariantViolations(room({ status: 'completed', stages })).join('；'), /已经结束/)
})

test('every plan stage must exist in the round', () => {
  const plan = { stages: [{ title: '实现' }, { title: '验收' }] }
  assert.match(invariantViolations(room({ plan })).join('；'), /没有落到轮次状态/)
})

test('one planner and one desktop executor at most', () => {
  assert.match(invariantViolations(room({ members: [{ role: 'lead' }, { role: 'lead' }] })).join('；'), /多个规划师/)
  const desktop = room({
    workspace: { capabilities: { desktop: true } },
    members: [{ role: 'lead' }, { role: 'worker' }, { role: 'worker' }],
  })
  assert.match(invariantViolations(desktop).join('；'), /多位执行官/)
})

test('a passed stage without an evidence fact is drift, not a structural violation', () => {
  const stages = [{ title: '实现', kind: 'deliverable', state: 'passed' }]
  const ctx = room({ stages })
  assert.deepEqual(invariantViolations(ctx), [])
  assert.match(projectionDrift(ctx, []).join('；'), /没有这一步的结果证据/)
  assert.deepEqual(projectionDrift(room({ stages }), [{ kind: 'evidence', meta: { stage: 0 } }]), [])
})

test('findings combine both', () => {
  const stages = [{ title: '实现', kind: 'deliverable', state: 'passed' }]
  const findings = studioFindings({ room: room({ stages }), messages: [] })
  assert.equal(findings.drift.length, 1)
  assert.deepEqual(findings.violations, [])
})


test('a stopped round is resumable, so its active stage is not a violation', () => {
  const room = {
    roomType: 'studio',
    status: 'stopped',
    stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
  }
  assert.deepEqual(invariantViolations(room), [])
  // 真正结束的轮次仍不能挂着进行中的阶段。
  assert.ok(invariantViolations({ ...room, status: 'completed' }).length > 0)
})
test('an open obligation must have an owner and only one open instance per key', () => {
  const room = {
    roomType: 'studio',
    stages: [{ title: '实现', state: 'active', clauseIds: ['c1'] }],
    workRound: {
      status: 'active',
      obligations: [
        { id: 'o1', state: 'open', semanticKey: 'execute:1:实现', attempt: 1, ownerMemberId: '' },
        { id: 'o2', state: 'open', semanticKey: 'execute:2:实现', attempt: 1, ownerMemberId: 'worker' },
        { id: 'o3', state: 'open', semanticKey: 'execute:2:实现', attempt: 1, ownerMemberId: 'worker' },
        { id: 'o4', state: 'failed', semanticKey: 'execute:3:实现', attempt: 1, ownerMemberId: '' },
      ],
    },
  }
  const findings = invariantViolations(room)
  assert.ok(findings.some(text => /义务 o1 没有 owner/.test(text)))
  assert.ok(findings.some(text => /execute:2:实现:1 同时有两个 open 实例/.test(text)))
  assert.equal(findings.some(text => /o4/.test(text)), false, '失败的义务不查 owner')
})

test('a completed round needs a passing verdict for every contract clause', () => {
  const room = {
    roomType: 'studio',
    stages: [
      { title: '实现', state: 'passed', clauseIds: ['c1'] },
      { title: '收尾', state: 'passed', clauseIds: ['c2'] },
    ],
    plan: { contract: { outcomes: [{ id: 'c1' }, { id: 'c2' }] } },
    workRound: { status: 'completed', obligations: [] },
  }
  const missing = invariantViolations(room, [{ kind: 'verdict', meta: { stage: 0, pass: true } }])
  assert.ok(missing.some(text => /契约要求 c2 没有通过的判定/.test(text)))
  const covered = invariantViolations(room, [
    { kind: 'verdict', meta: { stage: 0, pass: true } },
    { kind: 'verdict', meta: { stage: 1, pass: true } },
  ])
  assert.deepEqual(covered.filter(text => /契约要求/.test(text)), [])
})

test('a completed round cannot leave an open obligation', () => {
  const room = {
    roomType: 'studio',
    stages: [{ title: '实现', state: 'passed', clauseIds: ['c1'] }],
    plan: { contract: { outcomes: [{ id: 'c1' }] } },
    workRound: {
      status: 'completed',
      obligations: [{ id: 'o1', state: 'open', semanticKey: 'verify:1:v', attempt: 1, ownerMemberId: 'v' }],
    },
  }
  const findings = invariantViolations(room, [{ kind: 'verdict', meta: { stage: 0, pass: true } }])
  assert.ok(findings.some(text => /还有 1 个 open 义务/.test(text)))
})
