import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createStore } from '../store.js'
import { applyRoundEvents } from './command.js'
import { reduceRound } from '../../../shared/round-reducer.js'
import { ROUND_STATE_FIELDS } from '../../../shared/work-round.js'
import { TERMINAL_ROUND_STATUSES } from '../../../shared/states.js'

const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'lodge-replay-golden-'))
  return { dir, store: createStore({ dataDir: dir }) }
}

const terminal = new Set(['round.stopped', 'round.rejected', 'round.failed', 'round.superseded', 'round.completed'])

const eventsOf = (store, roomId, roundId, after) => store.db.prepare(
  'SELECT seq, type, payload, v FROM room_event WHERE room_id = ? AND round_id = ? AND seq > ? ORDER BY seq',
).all(roomId, roundId, after).map(row => ({
  seq: Number(row.seq),
  type: row.type,
  payload: JSON.parse(row.payload),
  v: Number(row.v),
}))

const snapshotOf = round => Object.fromEntries(ROUND_STATE_FIELDS.map(field => [field, round[field]]))

// 快照 + 水位后的事件，截到第一条终态事件（含）。
const replayFromSnapshot = ({ store, roomId, roundId, strict = false }) => {
  const round = store.readWorkRound(roundId)
  const state = snapshotOf(round)
  // 快照已经是终态：终态之后迟到的事件不属于这一轮。
  if (TERMINAL_ROUND_STATUSES.has(round.status)) return state
  const after = eventsOf(store, roomId, roundId, Number(round.appliedSeq) || 0)
  const stop = after.findIndex(event => terminal.has(event.type))
  const window = stop < 0 ? after : after.slice(0, stop + 1)
  return window.reduce((current, event) => reduceRound(current, event, { strict }), state)
}

const withRoom = fn => {
  const { dir, store } = temp()
  try {
    store.writeRoom({
      id: 'room-1', name: '工作室', state: 'active', activeRoundId: 'round-1',
      members: [], roomType: 'studio',
    })
    store.writeWorkRound({ id: 'round-1', roomId: 'room-1', goal: '重放', stages: [] })
    return fn(store)
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

test('an event written after the watermark is visible to replay, not yet to the snapshot', () => {
  withRoom(store => {
    store.appendEvent('room-1', 'wait.opened', { key: 'review:0:v', kind: 'review', stage: 0, owner: 'v' })
    const round = store.readWorkRound('round-1')
    assert.equal(round.waits, undefined, '快照还没应用这条事件')
    const replayed = replayFromSnapshot({ store, roomId: 'room-1', roundId: 'round-1' })
    assert.equal(replayed.waits.length, 1)
  })
})

test('applying the same event advances the watermark and replay matches the snapshot', () => {
  withRoom(store => {
    const wait = { key: 'review:0:v', kind: 'review', stage: 0, owner: 'v' }
    store.appendEvent('room-1', 'wait.opened', wait)
    applyRoundEvents({ store, roomId: 'room-1', events: [{ type: 'wait.opened', payload: wait }] })
    const round = store.readWorkRound('round-1')
    assert.equal(round.waits.length, 1)
    const replayed = replayFromSnapshot({ store, roomId: 'room-1', roundId: 'round-1' })
    assert.deepEqual(replayed.waits, round.waits)
  })
})

test('replay stops at the first terminal event', () => {
  withRoom(store => {
    const finished = store.finishWorkRound({
      roomId: 'room-1',
      roundId: 'round-1',
      status: 'completed',
      eventType: 'round.completed',
      eventPayload: {},
    })
    assert.ok(finished !== null)
    // 终态之后迟到的事件不进入重放窗口。
    store.appendEvent('room-1', 'wait.opened', { key: 'late', kind: 'review', stage: 0, owner: 'v' })
    const replayed = replayFromSnapshot({ store, roomId: 'room-1', roundId: 'round-1' })
    assert.deepEqual(replayed.waits ?? [], [])
  })
})
