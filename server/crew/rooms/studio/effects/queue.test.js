import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore } from '../../../store.js'
import { queueStudioEffect } from './queue.js'

const withStore = fn => {
  const root = mkdtempSync(join(tmpdir(), 'lodge-effects-'))
  const store = createStore({ dataDir: root })
  store.writeRoom({ id: 'room-1', roomType: 'studio', state: 'active', activeRoundId: 'round-1' })
  store.writeWorkRound({ id: 'round-1', roomId: 'room-1', ordinal: 1, status: 'active', stages: [], plan: {} })
  return Promise.resolve().then(() => fn(store)).finally(() => {
    store.db.close()
    rmSync(root, { recursive: true, force: true })
  })
}

test('an effect is written and applied once, then the queue item is done', () => withStore(async store => {
  const handled = []
  const live = { handleWork: async event => { handled.push(event); return true } }
  const result = await queueStudioEffect({
    store, live, roomId: 'room-1', roundId: 'round-1',
    kind: 'studio.dispatch', payload: { stageIndex: 1 }, dedupeKey: 'dispatch:1',
  })
  assert.equal(result.queued, true)
  assert.equal(result.handled, true)
  assert.equal(handled.length, 1)
  assert.equal(handled[0].kind, 'studio.dispatch')
  const row = store.db.prepare('SELECT status FROM work_item WHERE room_id = ?').get('room-1')
  assert.equal(row.status, 'done')
}))

test('a failed immediate send leaves the effect in the queue for the scheduler', () => withStore(async store => {
  const live = { handleWork: async () => { throw new Error('base down') } }
  const result = await queueStudioEffect({
    store, live, roomId: 'room-1', roundId: 'round-1',
    kind: 'studio.dispatch', payload: { stageIndex: 1 }, dedupeKey: 'dispatch:2',
  })
  assert.equal(result.queued, true)
  assert.equal(result.handled, false)
  const row = store.db.prepare('SELECT status, attempts FROM work_item WHERE room_id = ?').get('room-1')
  assert.equal(row.status, 'pending')
  // 当场失败不算一次领取：队列里的 attempts 要等调度器 claim 才加。
  assert.equal(Number(row.attempts), 0)

  // 重放：领取后用正常处理器跑一次，队列收口；不会因为失败丢失效果。
  const claimed = store.claimWork('room-1', { now: Date.now() + 5000 })
  assert.ok(claimed)
  assert.equal(await live.handleWork(claimed).catch(() => false), false)
  const ok = { handleWork: async () => true }
  assert.equal(await ok.handleWork(claimed), true)
  store.completeWork(claimed.id, { leaseToken: claimed.leaseToken })
  assert.equal(store.db.prepare('SELECT status FROM work_item WHERE room_id = ?').get('room-1').status, 'done')
}))

test('the same dedupe key does not create a second queue item or dispatch twice', () => withStore(async store => {
  let ran = 0
  const live = { handleWork: async () => { ran += 1; return true } }
  const options = {
    store, live, roomId: 'room-1', roundId: 'round-1',
    kind: 'studio.dispatch', payload: { stageIndex: 1 }, dedupeKey: 'dispatch:3',
  }
  await queueStudioEffect(options)
  const second = await queueStudioEffect(options)
  // 已经有一份在队列里（或已经做完）：对调用方仍是“队列接住了”，
  // 但不能再通过 fallback 当场派一次。
  assert.equal(second.queued, true)
  assert.equal(second.handled, false)
  assert.equal(ran, 1)
  const count = store.db.prepare('SELECT COUNT(*) AS n FROM work_item WHERE room_id = ?').get('room-1').n
  assert.equal(count, 1)
}))

test('a test double without handleWork still runs the fallback and leaves the effect queued', () => withStore(async store => {
  let fellBack = 0
  const result = await queueStudioEffect({
    store,
    live: {},
    roomId: 'room-1',
    roundId: 'round-1',
    kind: 'studio.dispatch',
    payload: { stageIndex: 1 },
    dedupeKey: 'dispatch:4',
    fallback: () => { fellBack += 1 },
  })
  assert.equal(fellBack, 1)
  assert.equal(result.queued, true)
  assert.equal(result.handled, true)
  assert.equal(store.db.prepare('SELECT status FROM work_item WHERE room_id = ?').get('room-1').status, 'pending')
}))
