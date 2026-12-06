import assert from 'node:assert/strict'
import test from 'node:test'
import { decidePlannerTurn, missingPlannerDecision } from './planner-decision.js'

const room = overrides => ({
  id: 'room-1',
  stages: [{ title: '实现', kind: 'deliverable', state: 'active', assignees: ['worker'] }],
  members: [{ id: 'planner', role: 'lead', roleKind: 'planner' }, { id: 'worker', role: 'worker', roleKind: 'executor' }],
  workRound: { id: 'round-1', status: 'active' },
  ...overrides,
})

const verdict = overrides => ({
  id: 'v1',
  kind: 'verdict',
  meta: {
    stage: 0,
    judgment: {
      version: 1,
      type: 'verdict',
      decision: 'reject',
      reason: '还要改',
      findings: [],
      stage: 0,
      evidenceId: 'e1',
      actorId: 'verifier',
      at: 1,
    },
    ...overrides,
  },
})

const submission = decision => ({
  name: 'mcp__lodge_gate__submit_decision',
  input: JSON.stringify({ decision, reason: '按原话改' }),
})

test('no rejected verdict means there is nothing to route', () => {
  assert.deepEqual(decidePlannerTurn({ room: room(), stageIndex: 0, turn: { reply: '' }, messages: [] }), { action: 'ignore' })
  assert.deepEqual(decidePlannerTurn({
    room: room(),
    stageIndex: 0,
    turn: { reply: '' },
    messages: [{ kind: 'verdict', meta: { stage: 0, judgment: { version: 1, type: 'verdict', decision: 'pass', reason: '', findings: [], stage: 0, evidenceId: 'e', actorId: 'v', at: 1 } } }],
  }), { action: 'ignore' })
})

test('a silent planner is nudged, then handed to the human', () => {
  const nudged = decidePlannerTurn({ room: room(), stageIndex: 0, turn: { reply: '' }, messages: [verdict()] })
  assert.equal(nudged.action, 'nudge')
  assert.equal(nudged.nudgeKey, '0:v1')
  const missing = decidePlannerTurn({ room: room(), stageIndex: 0, turn: { reply: '' }, messages: [verdict()], nudged: new Set(['0:v1']) })
  assert.equal(missing.action, 'missing')
  assert.equal(missingPlannerDecision({ stageIndex: 0, lead: 'planner', verdictId: 'v1' }).decision, 'human')
})

test('a rejection the platform already routed is not handed off a second time', () => {
  // 平台先落了一笔重做账（settle.js 写的那条 rework）；规划师回合晚到，不能再派一份工。
  const decision = decidePlannerTurn({
    room: room(),
    stageIndex: 0,
    turn: { reply: '' },
    messages: [verdict(), { kind: 'rework', meta: { stage: 0, verdictId: 'v1', source: 'verifier' } }],
    calls: [submission('rework')],
  })
  assert.deepEqual(decision, { action: 'ignore' })
  // 别的判定的重做账不算，这一份还没有人接手。
  assert.equal(decidePlannerTurn({
    room: room(),
    stageIndex: 0,
    turn: { reply: '' },
    messages: [verdict(), { kind: 'rework', meta: { stage: 0, verdictId: 'v0' } }],
    calls: [submission('rework')],
  }).action, 'decide')
})

test('a submitted decision becomes a rework judgment; the budget turns it into a human decision', () => {
  const decision = decidePlannerTurn({
    room: room(),
    stageIndex: 0,
    turn: { reply: '' },
    messages: [verdict()],
    calls: [submission('rework')],
  })
  assert.equal(decision.action, 'decide')
  assert.equal(decision.judgment.rejectTo, 'worker')

  const used = decidePlannerTurn({
    room: room(),
    stageIndex: 0,
    turn: { reply: '' },
    messages: [verdict(), { kind: 'rework', meta: { stage: 0 } }, { kind: 'rework', meta: { stage: 0 } }, { kind: 'rework', meta: { stage: 0 } }],
    calls: [submission('rework')],
  })
  assert.equal(used.judgment.decision, 'human')
  assert.match(used.judgment.reason, /重做次数用完了/)
})
