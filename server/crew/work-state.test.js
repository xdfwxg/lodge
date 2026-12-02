import assert from 'node:assert/strict'
import test from 'node:test'
import { WORK_PHASE, workStateOf } from './work-state.js'

const NOW = 10_000_000
const MINUTE = 60_000

const room = overrides => ({
  id: 'room-1',
  roomType: 'studio',
  state: 'active',
  stages: [{ kind: 'deliverable', state: 'active' }],
  assignments: [],
  busyMembers: [],
  turnQueue: [],
  approvals: [],
  lastProgressAt: NOW - 1000,
  ...overrides,
})

const assignment = overrides => ({
  id: 'a-1',
  roomId: 'room-1',
  stageIndex: 0,
  reason: 'dispatch',
  sentAt: NOW - 1000,
  createdAt: NOW - 1000,
  ...overrides,
})

const stateOf = (assignments, overrides = {}, messages = []) => workStateOf({
  room: room({ assignments, ...overrides }),
  assignments,
  messages,
  now: NOW,
})

test('a running turn is acting, even when nothing else is open', () => {
  const state = stateOf([], { turnQueue: [{ state: 'running', memberId: 'executor' }] })
  assert.equal(state.phase, WORK_PHASE.acting)
  assert.equal(state.because, 'turn-running')
  assert.equal(state.acting.memberId, 'executor')
  assert.equal(state.stuck, false)
})

test('a busy member is acting without a turn queue row', () => {
  const state = stateOf([], { busyMembers: ['verifier'] })
  assert.equal(state.phase, WORK_PHASE.acting)
  assert.equal(state.acting.memberId, 'verifier')
})

test('a dispatched handoff is waiting, not stuck, while the member still has time', () => {
  const state = stateOf([assignment()])
  assert.equal(state.phase, WORK_PHASE.waiting)
  assert.equal(state.waitingOn.kind, 'worker')
  assert.equal(state.waitingOn.memberId, null)
  assert.equal(state.stuck, false)
})

test('a dispatched handoff with no turn or sign of life is stuck after the lost window', () => {
  const state = stateOf([assignment({ sentAt: NOW - 3 * MINUTE, createdAt: NOW - 3 * MINUTE })])
  assert.equal(state.phase, WORK_PHASE.stuck)
  assert.equal(state.because, 'lost-handoff')
  assert.equal(state.stuck, true)
})

test('a report with no review yet is waiting inside the review-start window', () => {
  const state = stateOf([assignment({ submittedAt: NOW - 10_000, updatedAt: NOW - 10_000 })])
  assert.equal(state.phase, WORK_PHASE.waiting)
  assert.equal(state.waitingOn.kind, 'verifier')
  assert.equal(state.because, 'review-pending')
  assert.equal(state.stuck, false)
})

test('a report with no review after the review-start window is stuck', () => {
  // 真房：平台把结果交回后没有复核交接，房间静默空等。
  const state = stateOf([assignment({ submittedAt: NOW - 2 * MINUTE, updatedAt: NOW - 2 * MINUTE })])
  assert.equal(state.phase, WORK_PHASE.stuck)
  assert.equal(state.because, 'review-not-started')
  assert.equal(state.stuck, true)
})

test('a review handoff that just went out is waiting on the verifier', () => {
  const state = stateOf([
    assignment({ submittedAt: NOW - 10 * MINUTE, updatedAt: NOW - 10 * MINUTE }),
    assignment({ id: 'r-1', reason: 'review', toMemberId: 'verifier', sentAt: NOW - 5000, createdAt: NOW - 5000 }),
  ])
  assert.equal(state.phase, WORK_PHASE.waiting)
  assert.equal(state.waitingOn.kind, 'verifier')
  assert.equal(state.waitingOn.memberId, 'verifier')
  assert.equal(state.because, 'review-requested')
})

test('a review handoff nobody picked up is stuck', () => {
  const state = stateOf([
    assignment({ submittedAt: NOW - 10 * MINUTE, updatedAt: NOW - 10 * MINUTE }),
    assignment({ id: 'r-1', reason: 'review', toMemberId: 'verifier', sentAt: NOW - 2 * MINUTE, createdAt: NOW - 2 * MINUTE }),
  ])
  assert.equal(state.phase, WORK_PHASE.stuck)
  assert.equal(state.because, 'review-not-running')
})

test('a decision or approval waiting on a person is never a stall', () => {
  const decision = stateOf([], { pendingDecision: { status: 'open', stage: 0, question: '选哪条？' } })
  assert.equal(decision.phase, WORK_PHASE.waiting)
  assert.equal(decision.waitingOn.kind, 'human')
  assert.equal(decision.stuck, false)

  const approval = stateOf([], { approvals: [{ state: 'pending' }] })
  assert.equal(approval.waitingOn.kind, 'human')
  assert.equal(approval.stuck, false)
})

test('a blocked or merging stage is not reported as a stall', () => {
  assert.equal(stateOf([], { blocked: { stage: 0 } }).phase, WORK_PHASE.blocked)
  assert.equal(stateOf([], { mergeConflict: { stage: 0 } }).phase, WORK_PHASE.blocked)
})

test('an active stage with no assignment is stuck once progress goes quiet', () => {
  const quiet = stateOf([], { lastProgressAt: NOW - 10 * MINUTE })
  assert.equal(quiet.phase, WORK_PHASE.stuck)
  assert.equal(quiet.because, 'no-assignment')

  const fresh = stateOf([], { lastProgressAt: NOW - 1000 })
  assert.equal(fresh.phase, WORK_PHASE.waiting)
  assert.equal(fresh.stuck, false)
})

test('a verdict after the report hands the stage to the planner, not a stall', () => {
  const state = stateOf(
    [assignment({ submittedAt: NOW - 10 * MINUTE, updatedAt: NOW - 10 * MINUTE })],
    {},
    [{ kind: 'verdict', ts: NOW - 5 * MINUTE, meta: { stage: 0 } }],
  )
  assert.equal(state.phase, WORK_PHASE.waiting)
  assert.equal(state.waitingOn.kind, 'planner')
  assert.equal(state.because, 'review-finished')
})

test('a paused room is not a stall', () => {
  const state = stateOf([], { state: 'paused' })
  assert.equal(state.phase, WORK_PHASE.paused)
  assert.equal(state.stuck, false)
})

test('a non-studio room has no work state to report', () => {
  const state = stateOf([], { roomType: 'chat' })
  assert.equal(state.because, 'not-studio')
  assert.equal(state.stage, null)
})

test('the assignment list must be explicit', () => {
  assert.throws(() => workStateOf({ room: room({}) }), /明确的交接列表/)
})

test('a stopped or closed room has no live work', () => {
  const stopped = stateOf([], { state: 'stopped' })
  assert.equal(stopped.phase, WORK_PHASE.closed)
  assert.equal(stopped.because, 'room-stopped')
  const idle = stateOf([], { stages: [{ kind: 'deliverable', state: 'passed' }] })
  assert.equal(idle.phase, WORK_PHASE.idle)
  assert.equal(idle.because, 'no-active-stage')
})

test('a question or a planner handoff nobody picked up is traced to its owner', () => {
  const question = stateOf([], { openQuestion: '要 A 还是 B？' })
  assert.equal(question.waitingOn.kind, 'human')
  assert.equal(question.waitingOn.reason, 'question')

  const asked = stateOf([
    assignment({ id: 'd-1', reason: 'decision', toMemberId: 'planner', sentAt: NOW - 3 * MINUTE, createdAt: NOW - 3 * MINUTE }),
  ])
  assert.equal(asked.phase, WORK_PHASE.stuck)
  assert.equal(asked.because, 'lost-handoff')
  assert.equal(asked.waitingOn.memberId, 'planner')
})

test('recent activity keeps a stage that has not dispatched yet out of the stall window', () => {
  const state = stateOf([], {}, [{ kind: 'activity', authorId: 'executor', ts: NOW - 1000 }])
  assert.equal(state.phase, WORK_PHASE.waiting)
  assert.equal(state.because, 'stage-starting')
  assert.equal(state.stuck, false)
})
