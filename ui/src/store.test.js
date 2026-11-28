import assert from 'node:assert/strict'
import test from 'node:test'
import { createStore } from './store.js'

test('holding a member goes to that room, not whichever room is open', async () => {
  const calls = []
  const bridge = globalThis.lodge
  globalThis.lodge = {
    request: async (path, body) => {
      calls.push({ path, body })
      return { ok: true, status: 200, body: { ok: true } }
    },
  }
  try {
    const store = createStore()
    await store.holdMember('room-b', 'worker', true)
    assert.deepEqual(calls, [
      { path: '/api/rooms/room-b/hold', body: { memberId: 'worker', held: true } },
    ])
  } finally {
    if (bridge === undefined) delete globalThis.lodge
    else globalThis.lodge = bridge
  }
})

test('a burst of patches reaches the interface once per frame, not once per patch', async () => {
  const store = createStore()
  let notified = 0
  const off = store.subscribe(() => { notified += 1 })
  for (let i = 0; i < 20; i += 1) store.select(`room-${i}`)
  // 状态立即更新；通知合并到下一拍，只发一次。
  assert.equal(store.getSnapshot().activeId, 'room-19')
  assert.equal(notified, 0)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(notified, 1)
  off()
})
