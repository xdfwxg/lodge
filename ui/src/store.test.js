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

test('an older snapshot never rolls a room back', async () => {
  const { mergeRoomSnapshot, roomIsStale } = await import('./store.js')
  // 手里的房间已经到版本 9；先发的快照晚到，带的是版本 7。
  const local = [{ id: 'r1', version: 9, state: 'paused', messages: [{ id: 'm1', ts: 1, seq: 1, text: '新的一条' }] }]
  const fresh = [{ id: 'r1', version: 7, state: 'active', messages: [{ id: 'm0', ts: 0, seq: 0, text: '旧的一条' }] }]
  assert.equal(roomIsStale(fresh[0], local[0]), true)
  const merged = mergeRoomSnapshot(local, fresh)[0]
  assert.equal(merged.state, 'paused', '旧快照不能把房间退回 active')
  assert.equal(merged.version, 9)
  assert.deepEqual(merged.messages.map(message => message.id), ['m0', 'm1'], '历史消息照样合并')
  // 同版本或更新的快照照常覆盖。
  assert.equal(roomIsStale({ id: 'r1', version: 9 }, local[0]), false)
  assert.equal(mergeRoomSnapshot(local, [{ id: 'r1', version: 10, state: 'idle' }])[0].state, 'idle')
})

test('a reconnect prefers the finished message over a half-streamed placeholder', async () => {
  const { mergeRoomSnapshot } = await import('./store.js')
  const local = [{
    id: 'm1', seq: 7, ts: 100, kind: 'chat', text: '我认',
    messages: undefined,
  }]
  const fresh = [{ id: 'm1', seq: 7, ts: 140, kind: 'chat', text: '我认为这一步该先做检查。' }]
  const merged = mergeRoomSnapshot([{ id: 'r1', version: 1, messages: local }], [{ id: 'r1', version: 2, messages: fresh }])
  assert.equal(merged[0].messages[0].text, '我认为这一步该先做检查。', '终版比占位新，必须以终版为准')
  // 本地确实更新（例如刚收到的实时补丁）时保留本地的。
  const newerLocal = mergeRoomSnapshot(
    [{ id: 'r1', version: 1, messages: [{ id: 'm1', seq: 7, ts: 200, text: '最新' }] }],
    [{ id: 'r1', version: 2, messages: [{ id: 'm1', seq: 7, ts: 140, text: '旧' }] }],
  )
  assert.equal(newerLocal[0].messages[0].text, '最新')
})
