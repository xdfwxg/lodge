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
})

test('a running turn is acting, even when nothing else is open', () => {
  const state = stateOf([], { turnQueue: [{ state: 'running', memberId: 'executor' }] })
  assert.equal(state.phase, WORK_PHASE.acting)
  assert.equal(state.because, 'turn-running')
  assert.equal(state.acting.memberId, 'executor')
})

test('a busy member is acting without a turn queue row', () => {
  const state = stateOf([], { busyMembers: ['verifier'] })
  assert.equal(state.phase, WORK_PHASE.acting)
  assert.equal(state.acting.memberId, 'verifier')
})

test('a thinking-only turn stays claimed instead of being judged stuck', () => {
  // 2026-12-02 两间失败房的事实形态：验收员回合只有 thinking、0 次工具调用。
  // 没有新消息、进度也很久没动，但回合还在跑，这一步就是 acting，不是卡住。
  const state = stateOf([], {
    busyMembers: ['verifier'],
    lastProgressAt: NOW - 10 * MINUTE,
  }, [])
  assert.equal(state.phase, WORK_PHASE.acting)
  assert.equal(state.because, 'turn-running')
  assert.equal(state.acting.memberId, 'verifier')
})

test('a dispatched handoff is waiting', () => {
  const state = stateOf([assignment()])
  assert.equal(state.phase, WORK_PHASE.waiting)
  assert.equal(state.waitingOn.kind, 'worker')
  assert.equal(state.waitingOn.memberId, null)
  assert.equal(state.because, 'awaiting-worker')
})

test('a handoff that has waited a long time is still waiting, not stuck', () => {
  const state = stateOf([assignment({ toMemberId: 'worker', sentAt: NOW - 3 * MINUTE, createdAt: NOW - 3 * MINUTE })])
  assert.equal(state.phase, WORK_PHASE.waiting)
  assert.equal(state.because, 'awaiting-worker')
  assert.equal(state.waitingOn.memberId, 'worker')
})

test('a report with no review yet is waiting on the verifier', () => {
  const state = stateOf([assignment({ submittedAt: NOW - 10_000, updatedAt: NOW - 10_000 })])
  assert.equal(state.phase, WORK_PHASE.waiting)
  assert.equal(state.waitingOn.kind, 'verifier')
  assert.equal(state.because, 'review-pending')
})

test('a report that has waited a long time is still review-pending', () => {
  const state = stateOf([assignment({ submittedAt: NOW - 2 * MINUTE, updatedAt: NOW - 2 * MINUTE })])
  assert.equal(state.phase, WORK_PHASE.waiting)
  assert.equal(state.because, 'review-pending')
})

test('a review handoff is waiting on the verifier', () => {
  const state = stateOf([
    assignment({ submittedAt: NOW - 10 * MINUTE, updatedAt: NOW - 10 * MINUTE }),
    assignment({ id: 'r-1', reason: 'review', toMemberId: 'verifier', sentAt: NOW - 5000, createdAt: NOW - 5000 }),
  ])
  assert.equal(state.phase, WORK_PHASE.waiting)
  assert.equal(state.waitingOn.kind, 'verifier')
  assert.equal(state.waitingOn.memberId, 'verifier')
  assert.equal(state.because, 'review-requested')
})

test('a review handoff nobody has picked up yet is still waiting', () => {
  const state = stateOf([
    assignment({ submittedAt: NOW - 10 * MINUTE, updatedAt: NOW - 10 * MINUTE }),
    assignment({ id: 'r-1', reason: 'review', toMemberId: 'verifier', sentAt: NOW - 2 * MINUTE, createdAt: NOW - 2 * MINUTE }),
  ])
  assert.equal(state.phase, WORK_PHASE.waiting)
  assert.equal(state.because, 'review-requested')
})

test('a decision or approval waiting on a person is waiting', () => {
  const decision = stateOf([], { pendingDecision: { status: 'open', stage: 0, question: '选哪条？' } })
  assert.equal(decision.phase, WORK_PHASE.waiting)
  assert.equal(decision.waitingOn.kind, 'human')

  const approval = stateOf([], { approvals: [{ state: 'pending' }] })
  assert.equal(approval.waitingOn.kind, 'human')
})

test('a blocked or merging stage is blocked', () => {
  assert.equal(stateOf([], { blocked: { stage: 0 } }).phase, WORK_PHASE.blocked)
  assert.equal(stateOf([], { mergeConflict: { stage: 0 } }).phase, WORK_PHASE.blocked)
})

test('an active stage with no assignment owes the platform a start', () => {
  const quiet = stateOf([], { lastProgressAt: NOW - 10 * MINUTE })
  assert.equal(quiet.phase, WORK_PHASE.waiting)
  assert.equal(quiet.because, 'stage-starting')

  const fresh = stateOf([], { lastProgressAt: NOW - 1000 })
  assert.equal(fresh.phase, WORK_PHASE.waiting)
  assert.equal(fresh.because, 'stage-starting')
})

test('a verdict after the report hands the stage to the planner', () => {
  const state = stateOf(
    [assignment({ submittedAt: NOW - 10 * MINUTE, updatedAt: NOW - 10 * MINUTE })],
    {},
    [{ kind: 'verdict', ts: NOW - 5 * MINUTE, meta: { stage: 0 } }],
  )
  assert.equal(state.phase, WORK_PHASE.waiting)
  assert.equal(state.waitingOn.kind, 'planner')
  assert.equal(state.because, 'review-finished')
})

test('a paused room is paused', () => {
  const state = stateOf([], { state: 'paused' })
  assert.equal(state.phase, WORK_PHASE.paused)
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

test('a question or a planner handoff is traced to its owner', () => {
  const question = stateOf([], { openQuestion: '要 A 还是 B？' })
  assert.equal(question.waitingOn.kind, 'human')
  assert.equal(question.waitingOn.reason, 'question')

  const asked = stateOf([
    assignment({ id: 'd-1', reason: 'decision', toMemberId: 'planner', sentAt: NOW - 3 * MINUTE, createdAt: NOW - 3 * MINUTE }),
  ])
  assert.equal(asked.phase, WORK_PHASE.waiting)
  assert.equal(asked.because, 'awaiting-worker')
  assert.equal(asked.waitingOn.memberId, 'planner')
})

test('recent activity is display context, not a stall window', () => {
  const state = stateOf([], {}, [{ kind: 'activity', authorId: 'executor', ts: NOW - 1000 }])
  assert.equal(state.phase, WORK_PHASE.waiting)
  assert.equal(state.because, 'stage-starting')
})
