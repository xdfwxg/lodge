import assert from 'node:assert/strict'
import test from 'node:test'
import { NEXT_ACTION_MS, nextActionMissingOf, nextActionsOf } from './next-action.js'

const stage = { state: 'active', kind: 'deliverable' }
const room = over => ({
  state: 'active',
  stages: [stage],
  busyMembers: [],
  turnQueue: [],
  workRound: {
    id: 'round-1',
    status: 'active',
    updatedAt: 1_000,
    stages: [stage],
    waits: [],
  },
  ...over,
})

test('an active round with no running turn, wait, card or queued work is missing a next action', () => {
  const missing = nextActionMissingOf({ room: room(), now: 1_000 + NEXT_ACTION_MS })
  assert.equal(missing.stageIndex, 0)
  assert.equal(missing.idleFor, NEXT_ACTION_MS)
})

test('a running member, a human card, an open wait or queued work keeps the next action', () => {
  const now = 1_000 + NEXT_ACTION_MS
  assert.equal(nextActionMissingOf({ room: room({ busyMembers: ['worker'] }), now }), null)
  assert.equal(nextActionMissingOf({ room: room({ pendingDecision: { status: 'open' } }), now }), null)
  assert.equal(nextActionMissingOf({ room: room({ blocked: { stage: 0, reason: 'timeout' } }), now }), null)
  assert.equal(nextActionMissingOf({
    room: room({ workRound: { ...room().workRound, waits: [{ kind: 'review', stage: 0 }] } }),
    now,
  }), null)
  assert.equal(nextActionMissingOf({ room: room(), queue: [{ status: 'pending' }], now }), null)
})

test('a room that just wrote is not considered missing a next action yet', () => {
  assert.equal(nextActionMissingOf({ room: room(), now: 1_000 + 10_000 }), null)
})

test('every kind of human card keeps the next action', () => {
  const now = 1_000 + NEXT_ACTION_MS
  const cardRooms = [
    room({ workRound: { ...room().workRound, contractApproval: 'pending' } }),
    room({ openQuestion: '要保留旧格式吗？' }),
    room({ pendingSignoff: { stage: 0, reason: 'advisory' } }),
    room({ approvals: [{ id: 'a1', state: 'pending' }] }),
  ]
  for (const card of cardRooms) assert.equal(nextActionMissingOf({ room: card, now }), null)
})

test('a queued or running turn is the next action', () => {
  const now = 1_000 + NEXT_ACTION_MS
  assert.equal(nextActionMissingOf({ room: room({ turnQueue: [{ state: 'running' }] }), now }), null)
  assert.equal(nextActionMissingOf({ room: room({ turnQueue: [{ state: 'queued' }] }), now }), null)
})

test('all steps passed but the round still active is a completion gap, not a silence', () => {
  // 对账循环能补“收口”：这里必须报缺口，而不是因为没有 active 步骤就当没事。
  const passed = { state: 'passed', kind: 'deliverable' }
  const done = room({
    stages: [passed],
    workRound: { ...room().workRound, stages: [passed] },
  })
  const missing = nextActionMissingOf({ room: done, now: 1_000 + NEXT_ACTION_MS })
  assert.equal(missing.completionPending, true)
  assert.equal(missing.stageIndex, null)
})

test('the four sources are derived once, in one place', () => {
  const actions = nextActionsOf({
    room: room({
      busyMembers: ['worker'],
      pendingDecision: { status: 'open', stage: 0 },
      workRound: { ...room().workRound, waits: [{ kind: 'review', stage: 0, deadline: 2_000 }] },
    }),
    queue: [{ status: 'pending', kind: 'studio.dispatch' }],
    now: 1_500,
  }).actions
  assert.deepEqual([...new Set(actions.map(item => item.kind))].sort(), ['card', 'queue', 'running', 'wait'])
})

test('an inactive round has no next-action demand', () => {
  assert.equal(nextActionMissingOf({
    room: room({ workRound: { ...room().workRound, status: 'completed' } }),
    now: 1_000 + NEXT_ACTION_MS,
  }), null)
  assert.equal(nextActionMissingOf({
    room: room({ state: 'paused' }),
    now: 1_000 + NEXT_ACTION_MS,
  }), null)
})
