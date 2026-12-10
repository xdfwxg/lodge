import assert from 'node:assert/strict'
import test from 'node:test'
import { factsAskTextOf, missingFactsLabelOf } from '../../../../../shared/product-copy.js'
import { missingTurnFactsOf, ownerOfMissingFacts } from './turn-facts.js'

const contract = { revision: 2, outcomes: [{ id: 'c1', statement: 'a', acceptance: { kind: 'evidence', examples: [] } }] }
const packageOf = overrides => ({
  goal: '把报表做出来',
  stage: { title: '实现', deliverable: 'report.md', clauseIds: ['c1'] },
  contract,
  acceptance: [{ id: 'c1', statement: 'a' }],
  workPackage: { files: ['tools/report.mjs'], clauseIds: ['c1'] },
  baseline: { head: 'abc123' },
  environment: { workspace: 'worker', tools: ['read', 'write'] },
  planning: { engines: ['claude'], handoffBrief: null },
  ...overrides,
})

const evidenceOf = overrides => ({
  id: 'e1',
  text: '做完了',
  meta: { stage: 0, kind: 'result', changedFiles: ['tools/report.mjs'], diff: 'diff --git ...', ...overrides },
})

test('a dispatch package missing the goal or work package is refused', () => {
  const complete = missingTurnFactsOf('dispatch', { package: packageOf(), stageIndex: 0 })
  assert.deepEqual(complete.missing, [])
  const noGoal = missingTurnFactsOf('dispatch', { package: packageOf({ goal: '' }), stageIndex: 0 })
  assert.deepEqual(noGoal.missing, ['goal'])
  // 阶段本身有交付物/条款时，阶段级交付也算工作范围；这里把两者都清空才缺工作包。
  const noFiles = missingTurnFactsOf('dispatch', {
    package: packageOf({
      workPackage: { files: [] },
      stage: { title: '实现', deliverable: '', clauseIds: [] },
    }),
    stageIndex: 0,
  })
  assert.deepEqual(noFiles.missing, ['workPackage'])
})

test('a review without the delivery evidence is refused', () => {
  const complete = missingTurnFactsOf('review', {
    package: packageOf(),
    stageIndex: 0,
    evidence: evidenceOf(),
  })
  assert.deepEqual(complete.missing, [])
  const missing = missingTurnFactsOf('review', { package: packageOf(), stageIndex: 0 })
  assert.deepEqual(missing.missing, ['delivery'])
})

test('a decision needs the delivery, the trigger and the current contract revision', () => {
  const complete = missingTurnFactsOf('decision', {
    package: packageOf(),
    stageIndex: 0,
    evidence: evidenceOf(),
    pending: { existingTestChanges: ['test/report.test.js'] },
    judgment: { decision: 'reject', reason: '契约矛盾' },
  })
  assert.deepEqual(complete.missing, [])
  const missing = missingTurnFactsOf('decision', { package: packageOf(), stageIndex: 0 })
  assert.deepEqual(missing.missing, ['delivery', 'trigger'])
})

test('a delivery must be a result, not another kind of evidence', () => {
  // 传进来一份判定时，不能因为对象有字段就算“有交付”。
  const verdict = { id: 'v1', kind: 'evidence', meta: { kind: 'verdict', stage: 0 } }
  assert.deepEqual(
    missingTurnFactsOf('review', { package: packageOf(), stageIndex: 0, evidence: verdict }).missing,
    ['delivery'],
  )
  // 验证步骤可以没有 diff、没有文件、没有文字：它仍是一份结果，由验收员按检查判。
  const verified = { id: 'e10', kind: 'evidence', text: '', meta: { kind: 'result', stage: 0, changedFiles: [] } }
  assert.deepEqual(
    missingTurnFactsOf('review', { package: packageOf(), stageIndex: 0, evidence: verified }).missing,
    [],
  )
})

test('a grading decision needs the test-change fact it is deciding on', () => {
  const base = {
    package: packageOf(),
    stageIndex: 0,
    evidence: evidenceOf(),
    judgment: { decision: 'reject', reason: '测试期望变了' },
  }
  assert.deepEqual(missingTurnFactsOf('grading', { ...base, pending: { existingTestChanges: ['test/a.test.js'] } }).missing, [])
  assert.deepEqual(missingTurnFactsOf('grading', base).missing, ['testChanges'])
})

test('a legacy room without a contract is not asked for contract facts', () => {
  const legacy = missingTurnFactsOf('review', {
    package: packageOf({ contract: null, acceptance: [], contractRevision: null }),
    stageIndex: 0,
    room: { plan: { contract: null } },
    evidence: evidenceOf(),
  })
  assert.deepEqual(legacy.missing, [])
})

test('an unknown turn kind is refused instead of silently passing', () => {
  assert.deepEqual(missingTurnFactsOf('nope', {}).missing, ['kind'])
})

test('missing facts name their owner and a human-readable label', () => {
  // 目标只有用户能补；契约归规划师；交付是平台没读到。
  assert.equal(ownerOfMissingFacts(['goal']), 'user')
  assert.equal(ownerOfMissingFacts(['contractRevision', 'delivery']), 'planner')
  assert.equal(ownerOfMissingFacts(['delivery', 'environment']), 'platform')
  // 判定是平台带过来的票，缺了归平台补，不算规划师的活。
  assert.equal(ownerOfMissingFacts(['trigger']), 'platform')
  // 混在一起时按“最先能动手的人”算：用户 > 规划师 > 平台。
  assert.equal(ownerOfMissingFacts(['delivery', 'contract', 'goal']), 'user')
  assert.equal(missingFactsLabelOf(['goal', 'contractRevision', 'delivery']), '目标原话、要求版本、交付结果')
  assert.match(factsAskTextOf('user'), /目标/)
  assert.match(factsAskTextOf('planner'), /规划师/)
  assert.match(factsAskTextOf('platform'), /平台/)
  // 状态通知不写第二人称。
  assert.doesNotMatch(factsAskTextOf('user'), /你/)
})

test('the planner plan turn needs the goal', () => {
  assert.deepEqual(missingTurnFactsOf('plan', { package: packageOf() }).missing, [])
  // 引擎列表有则带；只有一台引擎的房间由名册兜底，不按缺处理。
  assert.deepEqual(
    missingTurnFactsOf('plan', { package: packageOf({ goal: '', planning: { engines: [] } }) }).missing,
    ['goal'],
  )
})
