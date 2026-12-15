import assert from 'node:assert/strict'
import test from 'node:test'
import { reduceRound } from './round-reducer.js'

const wait = (overrides = {}) => ({
  key: 'review:1:verifier',
  kind: 'review',
  owner: 'verifier',
  stage: 1,
  expectedEvent: 'review.verdict',
  since: 1000,
  deadline: 2000,
  ...overrides,
})

test('opening a wait adds it, and the same key replaces instead of duplicating', () => {
  const first = reduceRound({}, { type: 'wait.opened', payload: wait() })
  assert.equal(first.waits.length, 1)
  const second = reduceRound(first, { type: 'wait.opened', payload: wait({ since: 3000 }) })
  assert.equal(second.waits.length, 1)
  assert.equal(second.waits[0].since, 3000)
  assert.equal(first.waits[0].since, 1000, 'the reducer never mutates its input')
})

test('closing by key removes exactly that wait', () => {
  const state = { waits: [wait(), wait({ key: 'dispatch:1:worker', kind: 'dispatch', owner: 'worker' })] }
  const next = reduceRound(state, { type: 'wait.closed', payload: { key: 'review:1:verifier' } })
  assert.deepEqual(next.waits.map(item => item.key), ['dispatch:1:worker'])
})

test('closing by kind and stage removes the whole family', () => {
  const state = { waits: [wait(), wait({ key: 'review:2:verifier', stage: 2 }), wait({ key: 'dispatch:1:worker', kind: 'dispatch' })] }
  const next = reduceRound(state, { type: 'wait.closed', payload: { kind: 'review', stage: 1 } })
  assert.deepEqual(next.waits.map(item => item.stage), [2, 1])
  assert.equal(next.waits[1].kind, 'dispatch')
})

test('an overdue event marks only the named wait', () => {
  const state = { waits: [wait(), wait({ key: 'other' })] }
  const next = reduceRound(state, { type: 'wait.overdue', payload: { key: 'review:1:verifier', at: 5000 } })
  assert.equal(next.waits[0].expiredAt, 5000)
  assert.equal(next.waits[0].since, 1000, 'the wait itself is kept')
  assert.equal(next.waits[1].expiredAt, undefined)
})

test('an event from a domain that has not moved yet leaves the state untouched', () => {
  const state = { stage: 1, waits: [wait()] }
  assert.equal(reduceRound(state, { type: 'work.submitted', payload: {} }), state)
})

test('a semantic change set applies field from → to, and removals delete', () => {
  const state = { planRejections: 1, mergeConflict: { paths: ['a'] } }
  const next = reduceRound(state, {
    type: 'plan.applied',
    payload: {
      changes: [
        { field: 'planRejections', from: 1, to: 2 },
        { field: 'mergeConflict', removed: true },
      ],
    },
  })
  assert.equal(next.planRejections, 2)
  assert.equal('mergeConflict' in next, false)
})

test('a stage change set applies each stage state transition', () => {
  const state = { stages: [{ title: '实现', state: 'active' }, { title: '验收', state: 'pending' }] }
  const next = reduceRound(state, {
    type: 'stage.applied',
    payload: { stages: [{ stage: 0, from: 'active', to: 'passed' }], changes: [] },
  })
  assert.equal(next.stages[0].state, 'passed')
  assert.equal(next.stages[1].state, 'pending')
  assert.equal(state.stages[0].state, 'active', 'the reducer never mutates its input')
})

test('a stage transition whose from does not match the current state is rejected', () => {
  assert.throws(() => reduceRound(
    { stages: [{ state: 'passed' }] },
    { type: 'stage.applied', payload: { stages: [{ stage: 0, from: 'active', to: 'passed' }] } },
  ), /阶段状态已经变了/)
})

test('a stage target outside the transition table is rejected', () => {
  assert.throws(() => reduceRound(
    { stages: [{ state: 'active' }] },
    { type: 'stage.applied', payload: { stages: [{ stage: 0, from: 'active', to: 'blocked' }] } },
  ), /阶段转移不合法/)
})

test('strict replay rejects an unknown event type', () => {
  assert.throws(() => reduceRound({}, { type: 'nonsense.event' }, { strict: true }), /未登记的事件类型/)
  assert.deepEqual(reduceRound({}, { type: 'nonsense.event' }), {})
})


test('strict replay rejects an unknown event version', () => {
  assert.throws(
    () => reduceRound({}, { type: 'wait.opened', v: 9, payload: { key: 'k' } }, { strict: true }),
    /事件版本不认识/,
  )
})

test('a question event carries the plan card and never stacks a second question', () => {
  const first = reduceRound({}, {
    type: 'question.asked',
    payload: { text: '方案没过', planBlock: { plain: '交付物没写清楚', fix: 'planner', at: 1 } },
  })
  assert.equal(first.openQuestion, '方案没过')
  assert.equal(first.planBlock.plain, '交付物没写清楚')
  const second = reduceRound(first, { type: 'question.asked', payload: { text: '再问一个' } })
  assert.equal(second.openQuestion, '方案没过')
  assert.deepEqual(second.planBlock, first.planBlock)
})

test('the same plan reason is marked repeated after the previous wait was cleared', () => {
  const first = reduceRound({}, {
    type: 'question.asked',
    payload: { text: '方案没过', planBlock: { plain: '交付物没写清楚', fix: 'planner', at: 1 } },
  })
  const cleared = reduceRound(first, { type: 'question.answered', payload: {} })
  const second = reduceRound(cleared, {
    type: 'question.asked',
    payload: { text: '方案没过', planBlock: { plain: '交付物没写清楚', fix: 'planner', at: 2 } },
  })
  assert.equal(second.planBlock.repeated, true)
})

test('decision, planner decision, contract approval and inputs are pure state events', () => {
  const asked = reduceRound({}, { type: 'decision.asked', payload: { decision: { id: 'd1' } } })
  assert.deepEqual(asked.pendingDecision, { id: 'd1' })
  const decided = reduceRound({}, { type: 'planner.decided', payload: { decision: { kind: 'rework' } } })
  assert.deepEqual(decided.lastPlannerDecision, { kind: 'rework' })
  const approved = reduceRound({}, { type: 'contract.approved', payload: { revision: 2 } })
  assert.equal(approved.contractApproval, 'approved')
  const inputs = reduceRound({}, { type: 'round.inputs', payload: { inputs: { groups: ['g1'], files: [] } } })
  assert.deepEqual(inputs.inputs, { groups: ['g1'], files: [] })
})

test('a blocked event writes the one blocked shape', () => {
  const blocked = { stage: 0, reason: 'rework-budget', at: 1 }
  assert.deepEqual(reduceRound({}, { type: 'stage.blocked', payload: { blocked } }).blocked, blocked)
})

test('plan.committed starts the work stage, sets the boundary and clears the wait card', () => {
  const next = reduceRound({ openQuestion: '等回答', planBlock: { plain: 'x' }, lastPlanBlock: { plain: 'y' } }, {
    type: 'plan.committed',
    payload: {
      plan: { contract: { revision: 2 } },
      stages: [{ state: 'passed' }, { state: 'active', activatedAt: 1 }],
      contractApproval: 'pending',
      boundary: { sites: ['example.com'] },
      orchestration: 'parallel',
    },
  })
  assert.equal(next.plan.contract.revision, 2)
  assert.equal(next.stages[1].state, 'active')
  assert.equal(next.contractApproval, 'pending')
  assert.deepEqual(next.boundary, { sites: ['example.com'] })
  assert.equal(next.orchestration, 'parallel')
  assert.equal(next.openQuestion, null)
  assert.equal(next.planBlock, null)
  assert.equal(next.lastPlanBlock, null)
})

test('plan.rejected counts and plan.high_risk records the decision', () => {
  assert.equal(reduceRound({ planRejections: 1 }, { type: 'plan.rejected', payload: { count: 2 } }).planRejections, 2)
  assert.equal(reduceRound({}, { type: 'plan.high_risk', payload: { highRisk: true } }).highRisk, true)
})

test('contract.amended replaces the contract and the affected stage revision', () => {
  const next = reduceRound({
    plan: { contract: { revision: 2 } },
    stages: [{ contractRevision: 2 }],
    checkFloors: {},
    claimNudges: { 0: 3 },
  }, {
    type: 'contract.amended',
    v: 2,
    payload: {
      contractRevision: 2,
      plan: { contract: { revision: 3 } },
      stages: [{ contractRevision: 3 }],
      checkFloors: { c1: 10 },
      claimNudges: { 0: 0 },
      contractAmendedAt: 10,
    },
  })
  assert.equal(next.plan.contract.revision, 3)
  assert.equal(next.stages[0].contractRevision, 3)
  assert.deepEqual(next.checkFloors, { c1: 10 })
  assert.deepEqual(next.claimNudges, { 0: 0 })
  assert.equal(next.contractAmendedAt, 10)
  // v2 改版换一个会话边界：下一拍不再续旧上下文。
  assert.equal(next.sessionEpoch, 1)
  assert.equal(reduceRound({ ...next, sessionEpoch: 4 }, {
    type: 'contract.amended',
    v: 2,
    payload: { contractRevision: 3, plan: { contract: { revision: 4 } } },
  }).sessionEpoch, 5)
  // v1 旧事件重放不凭空改 epoch：旧快照和重放结果保持一致。
  assert.equal(reduceRound({ plan: { contract: { revision: 2 } }, sessionEpoch: 3 }, {
    type: 'contract.amended',
    payload: { contractRevision: 2, plan: { contract: { revision: 3 } } },
  }).sessionEpoch, 3)
})

test('a stale contract amendment leaves the state untouched', () => {
  const state = { plan: { contract: { revision: 3 } } }
  assert.equal(reduceRound(state, {
    type: 'contract.amended',
    payload: { contractRevision: 2, plan: { contract: { revision: 4 } } },
  }), state)
})

test('stage transitions use the shared rules', () => {
  const state = {
    stages: [
      { title: '实现', state: 'active' },
      { title: '验收与结论', state: 'pending' },
    ],
  }
  const passed = reduceRound(state, { type: 'stage.passed', payload: { stage: 0, at: 10, mergeTrailing: true, finalTitle: '验收与结论' } })
  assert.equal(passed.stages[0].state, 'passed')
  assert.equal(passed.stages[0].passedAt, 10)
  assert.equal(passed.stages[1].state, 'passed')
  assert.equal(passed.stages[1].passedAt, 10)
})

test('rewind clears later bases, conflict and the session boundary', () => {
  const state = {
    stages: [{ state: 'passed' }, { state: 'active' }],
    stageBases: { 0: 'a', 1: 'b' },
    stageBaseManifests: { 1: [] },
    mergeConflict: { stage: 1 },
    blocked: { stage: 1, reason: 'boundary' },
    lastPlannerDecision: { stage: 1 },
    openQuestion: '等回答',
    sessionEpoch: 2,
  }
  const next = reduceRound(state, { type: 'stage.rewind', payload: { stage: 0, at: 10 } })
  assert.equal(next.stages[0].state, 'active')
  assert.equal(next.stages[1].state, 'pending')
  assert.deepEqual(next.stageBases, { 0: 'a' })
  assert.deepEqual(next.stageBaseManifests, {})
  assert.equal(next.mergeConflict, null)
  assert.equal(next.blocked, null)
  assert.equal(next.lastPlannerDecision, null)
  assert.equal(next.openQuestion, null)
  assert.equal(next.sessionEpoch, 3)
})

test('rework clears the old decision, conflict, repair count and stop reason', () => {
  const state = {
    stages: [{ state: 'active' }],
    stageRepairs: { 0: { attempts: 1 } },
    mergeConflict: { stage: 0 },
    lastPlannerDecision: { stage: 0 },
    blocked: { stage: 0, reason: 'timeout' },
  }
  const next = reduceRound(state, { type: 'stage.rework', payload: { stage: 0 } })
  assert.equal(next.lastPlannerDecision, null)
  assert.equal(next.mergeConflict, null)
  assert.deepEqual(next.stageRepairs, {})
  assert.equal(next.blocked, null)
  // 别的步骤的停因不归这一步管。
  const other = reduceRound({ ...state, blocked: { stage: 1, reason: 'timeout' } }, { type: 'stage.rework', payload: { stage: 0 } })
  assert.deepEqual(other.blocked, { stage: 1, reason: 'timeout' })
})

test('stage scope, base, updated and merge events write one shape each', () => {
  const scoped = reduceRound({}, { type: 'stage.scope_granted', payload: { stage: 0, memberId: 'w', path: 'src/a.js' } })
  assert.deepEqual(scoped.scopeGrants, { 0: { w: ['src/a.js'] } })
  const based = reduceRound({}, { type: 'stage.base', payload: { stage: 0, base: 'head', manifest: ['a'] } })
  assert.deepEqual(based.stageBases, { 0: 'head' })
  assert.deepEqual(based.stageBaseManifests, { 0: ['a'] })
  const updated = reduceRound({}, { type: 'stage.updated', payload: { fields: { frictions: [{ kind: 'x' }] } } })
  assert.deepEqual(updated.frictions, [{ kind: 'x' }])
  const conflict = reduceRound({ blocked: { stage: 0 } }, { type: 'merge.conflict', payload: { conflict: { stage: 0, files: ['a'] } } })
  assert.deepEqual(conflict.mergeConflict, { stage: 0, files: ['a'] })
  assert.equal(conflict.blocked, null)
  const resolved = reduceRound(conflict, { type: 'merge.resolved', payload: { stage: 0 } })
  assert.equal(resolved.mergeConflict, null)
})

test('supplement facts are one-shot and stage-scoped', () => {
  const requested = reduceRound({}, {
    type: 'supplement.requested',
    payload: { supplement: { stage: 1, targets: ['w'], at: 10 } },
  })
  assert.deepEqual(requested.supplement, { stage: 1, targets: ['w'], at: 10 })
  const otherStage = reduceRound(requested, { type: 'supplement.consumed', payload: { stage: 0 } })
  assert.deepEqual(otherStage.supplement, requested.supplement)
  const consumed = reduceRound(requested, { type: 'supplement.consumed', payload: { stage: 1 } })
  assert.equal(consumed.supplement, null)
})

test('review nudges and retries write their fields', () => {
  const nudged = reduceRound({}, { type: 'review.claims_missing', payload: { stage: 0, count: 2 } })
  assert.deepEqual(nudged.claimNudges, { 0: 2 })
  const retried = reduceRound({ stages: [{ title: '实现' }] }, {
    type: 'review.retried',
    payload: { stage: 0, at: 10, evidenceId: 'ev-1', retried: true, reviewers: ['v'] },
  })
  assert.equal(retried.reviewRetriedAt, 10)
  assert.deepEqual(retried.reviewRetried, { evidenceId: 'ev-1', retried: true, at: 10 })
  assert.deepEqual(retried.stages[0].reviewers, ['v'])
  assert.equal(retried.stages[0].reviewEvidenceId, 'ev-1')
})

test('a human merge resolution records who resolved it, previews replace the list', () => {
  const resolved = reduceRound({ mergeConflict: { stage: 1 } }, {
    type: 'merge.resolved',
    payload: { stage: 1, resolvedAt: 20 },
  })
  assert.equal(resolved.mergeConflict, null)
  assert.deepEqual(resolved.mergeResolved, { stage: 1, at: 20 })
  const previewed = reduceRound({}, { type: 'preview.captured', payload: { previews: [{ stage: 0 }] } })
  assert.deepEqual(previewed.previews, [{ stage: 0 }])
})

test('a boundary amendment writes the round boundary', () => {
  const next = reduceRound({ boundary: { sites: ['a'] } }, {
    type: 'boundary.amended',
    payload: { boundary: { sites: ['a', 'b'] } },
  })
  assert.deepEqual(next.boundary, { sites: ['a', 'b'] })
})

test('a completed event carries the completion patch into replay', () => {
  const next = reduceRound({ status: 'active' }, {
    type: 'round.completed',
    payload: {
      status: 'completed',
      at: 10,
      patch: { completedAt: 9, completedCommit: 'abc', completion: { files: ['a'] } },
    },
  })
  assert.equal(next.status, 'completed')
  assert.equal(next.completedAt, 9)
  assert.equal(next.completedCommit, 'abc')
  assert.deepEqual(next.completion, { files: ['a'] })
})
