import assert from 'node:assert/strict'
import test from 'node:test'
import { plannerNarrationWanted } from './stage.js'
import { studioWorkerPrompt } from './prompts.js'

test('a rework with a new note asks the planner to say one line', () => {
  assert.equal(plannerNarrationWanted({ rework: true, note: '按退回意见重做', room: {} }), true)
})

test('a plain dispatch, or a rework without a note, does not wake the planner', () => {
  assert.equal(plannerNarrationWanted({ rework: false, note: '补充', room: {} }), false)
  assert.equal(plannerNarrationWanted({ rework: true, note: '   ', room: {} }), false)
})

test('while a person is being asked to decide, the planner is not woken again', () => {
  assert.equal(plannerNarrationWanted({
    rework: true,
    note: '按退回意见重做',
    room: { pendingDecision: { status: 'open' } },
  }), false)
  assert.equal(plannerNarrationWanted({
    rework: true,
    note: '按退回意见重做',
    room: { openQuestion: '用哪种口径？' },
  }), false)
})

test('a verifier rework is carried by the handoff, not another planner turn', () => {
  assert.equal(plannerNarrationWanted({
    rework: true,
    note: '三处断口',
    source: 'verifier',
    room: {},
  }), false)
})

test('only a human rework wakes the planner; machine reworks stay in the handoff', () => {
  assert.equal(plannerNarrationWanted({ rework: true, note: '改这一处', source: 'planner', room: {} }), false)
  const room = {
    id: 'r',
    goal: '做一步',
    plan: null,
    stages: [{ title: 'impl', deliverable: 'x', clauseIds: [] }],
    members: [],
  }
  const worker = studioWorkerPrompt({
    room,
    messages: [],
    memberId: 'w',
    stage: room.stages[0],
    index: 0,
    rework: true,
    note: '改这一处',
    source: 'planner',
  })
  assert.match(worker, /规划师说上一轮结果不对/)
  const resumed = studioWorkerPrompt({
    room,
    messages: [],
    memberId: 'w',
    stage: room.stages[0],
    index: 0,
    rework: true,
    note: '',
  })
  assert.match(resumed, /你让这一步重新做了一遍/)
  const platformResume = studioWorkerPrompt({
    room,
    messages: [],
    memberId: 'w',
    stage: room.stages[0],
    index: 0,
    rework: true,
    note: '',
    source: 'platform',
  })
  assert.match(platformResume, /平台重新派发这一步/)
})
