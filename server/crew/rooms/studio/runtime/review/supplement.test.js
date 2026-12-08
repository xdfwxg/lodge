import assert from 'node:assert/strict'
import test from 'node:test'
import { makeRoom, fakeStore } from '../live-turn-fixtures.test.js'
import { consumeSupplement, requestProofSupplement, supplementRequestOf } from './supplement.js'

test('the supplement fact exists before the nudge is sent, then narrows to delivered targets', async () => {
  const store = fakeStore(makeRoom())
  const seen = []
  const result = await requestProofSupplement({
    store,
    roomId: 'room-1',
    stageIndex: 0,
    targets: ['executor', 'other'],
    text: '补交',
    send: async target => {
      // 投递那一刻事实已经在了：执行官可能立刻开回合，不能等投递返回才写。
      seen.push({ target, supplement: store.readRoom('room-1').supplement })
    },
  })
  assert.equal(seen.length, 2)
  assert.equal(seen[0].supplement.stage, 0)
  assert.deepEqual(seen[0].supplement.targets, ['executor', 'other'])
  assert.deepEqual(result.targets, ['executor', 'other'])
  assert.deepEqual(store.readRoom('room-1').supplement.targets, ['executor', 'other'])
})

test('a supplement nobody received is withdrawn, not left as a bypass', async () => {
  const store = fakeStore(makeRoom())
  const result = await requestProofSupplement({
    store,
    roomId: 'room-1',
    stageIndex: 0,
    targets: ['executor'],
    text: '补交',
    send: async () => { throw new Error('base down') },
  })
  assert.equal(result.delivered, 0)
  assert.equal(store.readRoom('room-1').supplement ?? null, null)
})

test('a supplement turn is recognized by stage, target and start time only', () => {
  const room = makeRoom({ supplement: { stage: 1, targets: ['executor'], at: 10_000 } })
  assert.equal(supplementRequestOf({ room, stageIndex: 1, memberId: 'executor', startedAt: 10_100 }), true)
  assert.equal(supplementRequestOf({ room, stageIndex: 0, memberId: 'executor', startedAt: 10_100 }), false)
  assert.equal(supplementRequestOf({ room, stageIndex: 1, memberId: 'other', startedAt: 10_100 }), false)
  // 催之前就开跑的旧回合不算补交。
  assert.equal(supplementRequestOf({ room, stageIndex: 1, memberId: 'executor', startedAt: 4_000 }), false)
})

test('consuming clears only the stage that was requested', () => {
  const store = fakeStore(makeRoom({ supplement: { stage: 1, targets: ['executor'], at: 10_000 } }))
  consumeSupplement({ store, roomId: 'room-1', stageIndex: 0 })
  assert.equal(store.readRoom('room-1').supplement.stage, 1)
  consumeSupplement({ store, roomId: 'room-1', stageIndex: 1 })
  assert.equal(store.readRoom('room-1').supplement ?? null, null)
})
