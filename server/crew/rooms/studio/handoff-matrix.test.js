import assert from 'node:assert/strict'
import test from 'node:test'
import { alignmentPrompt } from '../create/prompts.js'
import { taskPackageOf } from '../../task-package.js'
import { studioWorkerPrompt } from './runtime/prompts.js'
import { verifierPromptOf } from './acceptance/review-prompts.js'
import { amendAcceptancePrompt } from './acceptance/amend-prompt.js'
import { exampleMismatchPrompt } from './acceptance/example-prompt.js'
import { buildDelivery, traceOfDelivery } from './delivery/delivery.js'

// 交接完整性矩阵的第一片验收：每一棒缺哪一类事实，这里就红。
const room = () => ({
  id: 'room-1',
  roomType: 'studio',
  goal: '把导出做出来',
  baseline: { head: 'abc123', dirtyFiles: ['.env'], dirtyStatus: ' D .env', capturedAt: 1 },
  plan: {
    contract: {
      revision: 3,
      hash: 'sha256:contract',
      outcomes: [{
        id: 'c1',
        statement: '导出按钮能用',
        observable: '点导出会下载 CSV',
        acceptance: { kind: 'evidence', examples: [{ input: '点导出', expect: '下载 CSV' }] },
      }],
      boundaries: ['只改导出'],
      nonGoals: [],
      assumptions: [],
    },
  },
  stages: [
    { title: '目标对齐', kind: 'decision', spine: true, state: 'passed' },
    { title: '实现', kind: 'deliverable', state: 'active', deliverable: '导出按钮能用', clauseIds: ['c1'], dependsOn: [0], packages: [{ title: '导出', files: ['src/export.js'], clauseIds: ['c1'] }] },
    { title: '收尾', kind: 'decision', spine: true, state: 'pending' },
  ],
  members: [
    { id: 'lead', name: '规划师', role: 'lead' },
    { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor' },
    { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier' },
  ],
  worktrees: { executor: '/tmp/executor', verifier: '/tmp/verifier' },
})

test('user → planner carries the goal, engines and verified checks', () => {
  const prompt = alignmentPrompt(taskPackageOf({
    room: room(),
    memberId: 'lead',
    engines: [{ id: 'claude', available: true }],
    checks: [{ command: 'npm test', status: 'passed', statement: '', examples: [] }],
  }))
  assert.match(prompt, /目标：把导出做出来/)
  assert.match(prompt, /可用引擎（engine）：claude/)
  assert.match(prompt, /npm test/)
})

test('planner → executor carries contract revision, plan position, baseline and package', () => {
  const current = room()
  const prompt = studioWorkerPrompt({
    room: current,
    messages: [],
    memberId: 'executor',
    stage: current.stages[1],
    workPackage: current.stages[1].packages[0],
    index: 1,
  })
  assert.match(prompt, /合同：第 3 版/)
  assert.match(prompt, /整轮阶段：目标对齐（已过）；第 1 步「实现」；收尾/)
  assert.match(prompt, /依赖：阶段 1/)
  assert.match(prompt, /起点：abc123，开工前已有 1 个改动/)
  assert.match(prompt, /src\/export\.js/)
  assert.match(prompt, /gate-context\.json/)
})

test('executor → verifier carries contract revision, position, evidence and prior rejections', () => {
  const current = room()
  const prompt = verifierPromptOf({
    room: current,
    stage: current.stages[1],
    stageIndex: 1,
    verifier: 'verifier',
    evidence: { id: 'e1', meta: { changedFiles: ['src/export.js'], diff: 'diff --git a/src/export.js' } },
    meta: {
      changedFiles: ['src/export.js'],
      diff: 'diff --git a/src/export.js',
      baseline: { head: 'abc123' },
      resultText: '导出按钮加好了',
    },
    messages: [{ id: 'r1', kind: 'rework', meta: { stage: 1, note: '下划线被当成连接符' } }],
  })
  assert.match(prompt, /合同版本：第 3 版/)
  assert.match(prompt, /整轮阶段：目标对齐（已过）；第 1 步「实现」；收尾/)
  assert.match(prompt, /交付起点：abc123/)
  assert.match(prompt, /src\/export\.js/)
  assert.match(prompt, /之前的退回（事实，不含执行对话）/)
  assert.match(prompt, /下划线被当成连接符/)
})

test('verifier → executor carries the full executor view plus the NCR', () => {
  const current = room()
  const prompt = studioWorkerPrompt({
    room: current,
    messages: [],
    memberId: 'executor',
    stage: current.stages[1],
    workPackage: current.stages[1].packages[0],
    index: 1,
    rework: true,
    note: '不合格报告（第 1 次）：\n- [c1] 导出失败',
  })
  assert.match(prompt, /合同：第 3 版/)
  assert.match(prompt, /整轮阶段：/)
  assert.match(prompt, /不合格报告（第 1 次）/)
  assert.match(prompt, /导出失败/)
})

test('verifier → planner carries the contract and the plan', () => {
  const current = room()
  const gap = amendAcceptancePrompt({ stageIndex: 1, stageTitle: '实现', gaps: [{ clauseId: 'c1', why: '没检查盯着' }], room: current })
  const example = exampleMismatchPrompt({ stageIndex: 1, stageTitle: '实现', examples: [], reason: '', room: current })
  for (const prompt of [gap, example]) {
    assert.match(prompt, /当前契约：/)
    assert.match(prompt, /\[c1\] 导出按钮能用/)
    assert.match(prompt, /当前计划：/)
  }
})

test('delivery carries the contract revision, every verdict and the trace snapshot', () => {
  const current = room()
  const messages = [
    { id: 'e1', kind: 'evidence', seq: 1, meta: { stage: 1, kind: 'result', assignmentId: 'as-1', obligationId: 'obl-1', contractRevision: 3, viewHash: 'sha256:view', changedFiles: ['src/export.js'] } },
    { id: 'v1', kind: 'verdict', seq: 2, authorId: 'verifier', meta: { stage: 1, pass: true, evidenceId: 'e1' } },
  ]
  const trace = traceOfDelivery(current, messages)
  assert.equal(trace.contractRevision, 3)
  assert.equal(trace.stages[1].assignmentId, 'as-1')
  assert.equal(trace.stages[1].passed, true)
  assert.equal(trace.clauses[0].id, 'c1')
  assert.equal(trace.clauses[0].passed, true)
  const delivery = buildDelivery({ ...current, completedAt: 1 }, messages)
  assert.equal(delivery.trace.contractRevision, 3)
})
