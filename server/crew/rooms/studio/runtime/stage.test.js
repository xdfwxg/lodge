import assert from 'node:assert/strict'
import test from 'node:test'
import { plannerNarrationWanted } from './stage.js'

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
