import assert from 'node:assert/strict'
import test from 'node:test'
import { decideEmptyTurn, decideStaleTurn, decideStoppedTurn } from './turn-capture-decision.js'

const room = {
  id: 'room-1',
  members: [{ id: 'worker', role: 'worker', roleKind: 'executor', name: '小王' }],
}

test('a worker turn that started before the stage or assignment is stale', () => {
  const stage = decideStaleTurn({ room, role: 'worker', memberId: 'worker', startedAt: 1000, stageActivatedAt: 7000 })
  assert.equal(stage.stale, true)
  assert.equal(stage.reason, 'stage-started')
  assert.match(stage.noticeText, /这一步刚开始/)

  const assignment = decideStaleTurn({ room, role: 'worker', memberId: 'worker', startedAt: 1000, assignmentSentAt: 7000 })
  assert.equal(assignment.reason, 'assignment')
  assert.match(assignment.noticeText, /这一步已经重开/)

  // 五秒容差内不算迟到。
  assert.equal(decideStaleTurn({ room, role: 'worker', memberId: 'worker', startedAt: 6000, stageActivatedAt: 7000 }).stale, false)
  assert.equal(decideStaleTurn({ room, role: 'lead', startedAt: 0, stageActivatedAt: 7000 }).stale, false)
})

test('a turn on an already submitted handoff is late, not a second result', () => {
  const late = decideStaleTurn({
    room,
    role: 'worker',
    memberId: 'worker',
    startedAt: 8000,
    stageActivatedAt: 7000,
    assignmentSentAt: 7000,
    assignmentSubmitted: true,
  })
  assert.equal(late.stale, true)
  assert.equal(late.reason, 'assignment-submitted')
  assert.match(late.noticeText, /已经交回过/)
  // 未交回的新回合照常处理。
  assert.equal(decideStaleTurn({
    room,
    role: 'worker',
    memberId: 'worker',
    startedAt: 8000,
    stageActivatedAt: 7000,
    assignmentSentAt: 7000,
  }).stale, false)
  // 平台明确要过一次补交：已交回的交接也要收下这一回合。
  assert.equal(decideStaleTurn({
    room,
    role: 'worker',
    memberId: 'worker',
    startedAt: 8000,
    stageActivatedAt: 7000,
    assignmentSentAt: 7000,
    assignmentSubmitted: true,
    supplementRequested: true,
  }).stale, false)
})

const stopped = overrides => decideStoppedTurn({
  room,
  stopReason: 'incomplete',
  memberId: 'worker',
  role: 'worker',
  closureTool: 'submit_work',
  hasAssignment: true,
  assignmentOpen: true,
  sendAvailable: true,
  ...overrides,
})

test('a paused room keeps the assignment as it is', () => {
  assert.deepEqual(stopped({ pausedByUser: true }), { action: 'paused' })
})

test('an incomplete turn is reminded once with its closure tool', () => {
  const nudge = stopped()
  assert.equal(nudge.action, 'nudge')
  assert.equal(nudge.closureTool, 'submit_work')
  assert.match(nudge.nudge.join('\n'), /lodge_gate_submit_work/)
  assert.match(nudge.noticeText, /已经提醒它用 lodge_gate_submit_work/)
})

test('a planner nudge asks for a decision, not work', () => {
  const nudge = stopped({ role: 'lead', closureTool: 'submit_decision' })
  assert.equal(nudge.closureTool, 'submit_decision')
  assert.match(nudge.nudge.join('\n'), /lodge_gate_submit_decision/)
})

test('after one reminder, or without a reachable member, the turn closes', () => {
  assert.equal(stopped({ nudgedSinceSubmit: true }).action, 'close')
  assert.equal(stopped({ sendAvailable: false }).action, 'close')
  assert.equal(stopped({ assignmentClosed: true }).action, 'close')
  assert.equal(stopped({ hasAssignment: false }).action, 'close')
})

test('a stopped turn labels how it stopped and marks a submitted delivery as stalled', () => {
  assert.equal(stopped({ nudgedSinceSubmit: true }).stopLabel, '没有交回结果')
  assert.equal(stopped({ nudgedSinceSubmit: true, stopReason: 'stopped' }).stopLabel, '被停下')
  assert.equal(stopped({ nudgedSinceSubmit: true, stopReason: 'failed' }).stopLabel, 'failed')

  const submitted = stopped({ nudgedSinceSubmit: true, assignmentSubmitted: true, assignmentReason: 'retry' })
  assert.equal(submitted.stalled, true)
  const dispatched = stopped({ nudgedSinceSubmit: true, assignmentSubmitted: true, assignmentReason: 'review' })
  assert.equal(dispatched.stalled, false)
})

test('an empty turn only drops a pending parallel assignment', () => {
  assert.deepEqual(decideEmptyTurn({ toolCalls: 1, reply: '' }), { action: 'capture' })
  assert.deepEqual(decideEmptyTurn({ toolCalls: 0, reply: 'hello' }), { action: 'capture' })
  assert.deepEqual(decideEmptyTurn({ toolCalls: 0, reply: '' }), { action: 'empty' })
  assert.deepEqual(decideEmptyTurn({ toolCalls: 0, reply: '', pendingForMember: true }), { action: 'drop-pending' })
})
