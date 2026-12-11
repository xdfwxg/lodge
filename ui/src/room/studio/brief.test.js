import assert from 'node:assert/strict'
import test from 'node:test'
import { studioBriefOf } from './brief.js'

const members = [
  { id: 'planner', name: '规划师', role: 'lead' },
  { id: 'executor', name: '执行官', role: 'worker' },
  { id: 'verifier', name: '验收员', role: 'verifier' },
]

const room = over => ({
  id: 'room-1',
  state: 'active',
  members,
  busyMembers: [],
  stages: [
    { title: '目标对齐', kind: 'decision', state: 'passed' },
    { title: '写导出', kind: 'deliverable', state: 'active' },
  ],
  messages: [],
  verification: {
    counts: { total: 3, verified: 2, open: 1, rejected: 0, waived: 0, human: 0, highRisk: 1 },
    obligations: [],
  },
  ...over,
})

test('the brief says the step, who is doing it, and what is proven', () => {
  const brief = studioBriefOf(room({
    busyMembers: ['executor'],
    messages: [
      { kind: 'verdict', authorId: 'verifier', meta: { pass: true, stage: 1, judgment: { reason: '点导出会下载 CSV' } } },
    ],
  }))
  assert.match(brief.step, /写导出/)
  assert.equal(brief.doing, '执行官在做')
  assert.equal(brief.lastVerified, '点导出会下载 CSV')
  assert.equal(brief.verifiedBy, '验收员')
  assert.equal(brief.counts.verified, 2)
})

test('waiting for a person is one line, and a decision is the one thing to do', () => {
  const brief = studioBriefOf(room({
    wait: { label: '验收员的结论' },
    pendingDecision: { status: 'open', title: '要不要保留旧格式' },
  }))
  assert.equal(brief.waiting, '验收员的结论')
  assert.equal(brief.decision, '要不要保留旧格式')
})

test('the ledger keeps which clause was verified, waived or still open, and who verified it', () => {
  const brief = studioBriefOf(room({
    messages: [{
      kind: 'verdict',
      authorId: 'verifier',
      meta: { pass: true, stage: 0, judgment: { judgments: [{ clauseId: 'c1', decision: 'pass' }] } },
    }],
    verification: {
      counts: { total: 3, verified: 1, open: 1, rejected: 0, waived: 1, human: 0, highRisk: 1 },
      obligations: [
        { stage: 0, clauseId: 'c1', label: '导出可用', state: 'verified', risk: 'normal', depth: 'machine' },
        { stage: 0, clauseId: 'c2', label: '旧格式保留', state: 'waived', risk: 'normal', depth: 'review' },
        { stage: 0, clauseId: 'c3', label: '错误提示看得懂', state: 'open', risk: 'high', depth: 'human' },
      ],
    },
  }))
  assert.deepEqual(brief.obligations.map(item => [item.label, item.state, item.by]), [
    ['导出可用', 'verified', '验收员'],
    ['旧格式保留', 'waived', ''],
    ['错误提示看得懂', 'open', ''],
  ])
})

test('when the server projects one next action, the brief reads that one', () => {
  const waiting = studioBriefOf(room({
    wait: { label: '验收员的结论' },
    nextAction: { active: true, action: { kind: 'wait', wait: 'review' } },
  }))
  assert.equal(waiting.waiting, '验收员的结论')
  const queued = studioBriefOf(room({ nextAction: { active: true, action: { kind: 'queue' } } }))
  assert.equal(queued.doing, '平台在派发')
})

test('a chat room and a room with nothing to say have no brief', () => {
  assert.equal(studioBriefOf(room({ modeCapabilities: { stages: false } })), null)
  assert.equal(studioBriefOf({
    id: 'empty',
    members: [],
    stages: [],
    messages: [],
    verification: { counts: { total: 0 }, obligations: [] },
  }), null)
})
