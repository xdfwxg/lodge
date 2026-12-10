import assert from 'node:assert/strict'
import test from 'node:test'
import {
  decideAlignAutoConfirm,
  decideBootstrap,
  decideControlAction,
  decidePlannerIntent,
  decideSignoffAutoConfirm,
} from './planner-command-decision.js'

const call = (name, input = {}) => ({ name: `mcp__lodge_gate__${name}`, input: JSON.stringify(input) })
const noCall = null

test('a lead control call runs before anything else and only when wired', () => {
  const resume = call('resume_round')
  assert.deepEqual(decideControlAction({ leadTurn: true, calls: [resume], available: { resume: true } }).action, 'resume')
  assert.equal(decideControlAction({ leadTurn: true, calls: [resume], available: {} }).action, 'none')
  assert.equal(decideControlAction({ leadTurn: false, calls: [resume], available: { resume: true } }).action, 'none')

  const stop = call('stop_round', { reason: '不值得继续' })
  assert.equal(decideControlAction({ leadTurn: true, calls: [stop], available: { stop: true } }).action, 'stop')

  const rewind = call('rewind_stage', { stage: 2, note: '重做第二步' })
  const decision = decideControlAction({ leadTurn: true, calls: [rewind], available: { rewind: true } })
  assert.equal(decision.action, 'rewind')
  assert.deepEqual(decision.request, { stage: 1, note: '重做第二步' })
})

test('planner intents follow the priority order and stop on a closed round', () => {
  assert.equal(decidePlannerIntent({ roundOpen: false }).action, 'closed')
  assert.equal(decidePlannerIntent({ role: 'worker', isLead: false }).action, 'none')

  const amend = decidePlannerIntent({
    role: 'lead',
    isLead: true,
    calls: [call('amend_acceptance', { outcomeId: 'o1', kind: 'judgment', why: '人看' })],
    amendAvailable: true,
    planAvailable: true,
  })
  assert.equal(amend.action, 'amend')
  assert.deepEqual(amend.amendments.map(item => item.outcomeId), ['o1'])
  // 一轮里改两条要求：两条都要交给平台，不能只落最后一条。
  const both = decidePlannerIntent({
    role: 'lead',
    isLead: true,
    calls: [
      call('amend_acceptance', { outcomeId: 'o1', kind: 'judgment', why: '人看' }),
      call('amend_acceptance', { outcomeId: 'o2', kind: 'judgment', why: '换一种验法' }),
    ],
    amendAvailable: true,
  })
  assert.equal(both.action, 'amend')
  assert.deepEqual(both.amendments.map(item => item.outcomeId), ['o1', 'o2'])

  const plan = decidePlannerIntent({
    role: 'lead',
    isLead: true,
    calls: [{ name: 'mcp__lodge_gate__submit_plan', input: '{' }],
    planAvailable: true,
  })
  assert.equal(plan.action, 'plan')

  const question = decidePlannerIntent({
    role: 'lead',
    isLead: true,
    calls: [call('ask_question', { question: '用哪个字体？' })],
    decisionContext: { at: 1 },
  })
  assert.equal(question.action, 'question')
  assert.equal(question.question.text, '用哪个字体？')
})

test('bootstrap nags once, then settles; an open question or an executor stops it', () => {
  const room = overrides => ({
    members: [{ id: 'planner', role: 'lead' }],
    workRound: { plan: null },
    openQuestion: null,
    pendingDecision: null,
    ...overrides,
  })
  assert.deepEqual(decideBootstrap({ room: room(), isLead: true }), { action: 'nudge' })
  assert.deepEqual(decideBootstrap({ room: room(), isLead: true, notified: true }), { action: 'settle' })
  assert.deepEqual(decideBootstrap({ room: room({ members: [{ id: 'planner', role: 'lead' }, { id: 'w', role: 'executor' }] }), isLead: true }), { action: 'none' })
  assert.deepEqual(decideBootstrap({ room: room({ openQuestion: '选哪个？' }), isLead: true }), { action: 'none' })
  assert.deepEqual(decideBootstrap({ room: room(), isLead: false }), { action: 'none' })
})

test('alignment auto-confirms only for a spoken planner with a crew', () => {
  const room = overrides => ({
    stages: [{ kind: 'decision', spine: true, title: '目标对齐', state: 'active' }],
    members: [{ id: 'planner', role: 'lead' }, { id: 'w', role: 'executor' }],
    workRound: { status: 'active' },
    openQuestion: null,
    ...overrides,
  })
  assert.equal(decideAlignAutoConfirm({ room: room(), isLead: true, turn: { reply: '对齐完了' } }), true)
  assert.equal(decideAlignAutoConfirm({ room: room(), isLead: true, turn: { reply: '  ' } }), false)
  assert.equal(decideAlignAutoConfirm({ room: room({ openQuestion: '还在问' }), isLead: true, turn: { reply: '好' } }), false)
  assert.equal(decideAlignAutoConfirm({ room: room(), isLead: false, turn: { reply: '对齐完了' } }), false)
})

test('signoff auto-confirms only after a passed verdict with no later work stage', () => {
  const room = overrides => ({
    stages: [{ title: '实现', state: 'active' }],
    ...overrides,
  })
  const passed = [{ seq: 5, kind: 'verdict', meta: { stage: 0, pass: true } }]
  const rejected = [{ seq: 5, kind: 'verdict', meta: { stage: 0, pass: false } }]
  assert.equal(decideSignoffAutoConfirm({ room: room(), isLead: true, messages: passed, stageIndex: 0 }), true)
  assert.equal(decideSignoffAutoConfirm({ room: room(), isLead: true, messages: rejected, stageIndex: 0 }), false)
  assert.equal(decideSignoffAutoConfirm({ room: room(), isLead: false, messages: passed, stageIndex: 0 }), false)
  assert.equal(decideSignoffAutoConfirm({
    room: room({ stages: [{ title: '实现', state: 'active' }, { title: '收尾', state: 'pending' }] }),
    isLead: true,
    messages: passed,
    stageIndex: 0,
  }), false)
})

test('a pending grading-standard change blocks auto-signoff until it is resolved', () => {
  const passed = [{ seq: 5, ts: 100, kind: 'verdict', meta: { stage: 0, pass: true } }]
  const events = [{ type: 'review.standard_edit_routed', at: 200, payload: { stage: 0, contractRevision: 1 } }]
  const unchanged = {
    stages: [{ title: '实现', state: 'active', contractRevision: 1 }],
    plan: { contract: { revision: 1 } },
  }
  assert.equal(decideSignoffAutoConfirm({
    room: unchanged,
    isLead: true,
    messages: passed,
    events,
    stageIndex: 0,
  }), false)
  // 规划师改版后解除。
  assert.equal(decideSignoffAutoConfirm({
    room: {
      stages: [{ title: '实现', state: 'active', contractRevision: 2 }],
      plan: { contract: { revision: 2 } },
    },
    isLead: true,
    messages: passed,
    events,
    stageIndex: 0,
  }), true)
  // 返工后新的通过票晚于这次路由，也解除。
  assert.equal(decideSignoffAutoConfirm({
    room: unchanged,
    isLead: true,
    messages: [{ seq: 9, ts: 300, kind: 'verdict', meta: { stage: 0, pass: true } }],
    events,
    stageIndex: 0,
  }), true)
  // 老房间没有契约版本可升：路由之后没有新的通过票时不能放行。
  const legacy = {
    stages: [{ title: '实现', state: 'active', contractRevision: 1 }],
    plan: { contract: null },
  }
  assert.equal(decideSignoffAutoConfirm({
    room: legacy,
    isLead: true,
    messages: passed,
    events: [{ type: 'review.standard_edit_routed', at: 200, payload: { stage: 0, contractRevision: null } }],
    stageIndex: 0,
  }), false)
  // 规划师改的是别的阶段、这一阶段的版本没动：不能算回答了这一步的判分标准问题。
  assert.equal(decideSignoffAutoConfirm({
    room: {
      stages: [{ title: '实现', state: 'active', contractRevision: 1 }],
      plan: { contract: { revision: 2 } },
    },
    isLead: true,
    messages: passed,
    events,
    stageIndex: 0,
  }), false)
})

