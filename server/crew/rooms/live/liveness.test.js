import assert from 'node:assert/strict'
import test from 'node:test'
import { heartbeatOwnerOf } from './liveness.js'
import { turnStartedAtOf } from '../../../../shared/turn-time.js'

const room = {
  members: [{ id: 'worker', body: { ref: 'bot-worker' } }],
  chatRoom: { sessionRef: 'thread-group' },
  chatHost: { memberRef: 'bot-host' },
}

test('a heartbeat from a member private thread belongs to that member', () => {
  const members = new Map([['worker', { sessionRef: 'thread-worker' }]])
  assert.deepEqual(
    heartbeatOwnerOf({ room, event: { sessionRef: 'thread-worker' }, members }),
    { memberId: 'worker' },
  )
})

test('a group-thread heartbeat belongs to the member the base says is running', () => {
  // 工作室的成员回合就发生在群线程里：没有这一条，派工预期只能等回合结束才销，
  // 长回合会在 120 秒时被监督面当成“没有开工”。
  assert.deepEqual(
    heartbeatOwnerOf({ room, event: { sessionRef: 'thread-group', memberRef: 'bot-worker' }, members: new Map() }),
    { memberId: 'worker' },
  )
})

test('a group-thread heartbeat with no member identity is a room chat heartbeat', () => {
  assert.deepEqual(
    heartbeatOwnerOf({ room, event: { sessionRef: 'thread-group', memberRef: 'bot-host' }, members: new Map() }),
    { chat: true },
  )
  assert.deepEqual(
    heartbeatOwnerOf({ room, event: { sessionRef: 'thread-group' }, members: new Map() }),
    { chat: true },
  )
})

test('a heartbeat from an unrelated thread is ignored', () => {
  assert.equal(heartbeatOwnerOf({ room, event: { sessionRef: 'other' }, members: new Map() }), null)
})

test('a turn start time is derived from at - durationMs, never the end time', () => {
  assert.equal(turnStartedAtOf({ turn: { startedAt: 100 } }), 100)
  assert.equal(turnStartedAtOf({ turn: { at: 10_000, durationMs: 4_000 } }), 6_000)
  assert.equal(turnStartedAtOf({ turn: { at: 10_000 } }), 10_000)
  assert.equal(turnStartedAtOf({ at: 10_000 }), 10_000)
  assert.equal(turnStartedAtOf(null), null)
})
