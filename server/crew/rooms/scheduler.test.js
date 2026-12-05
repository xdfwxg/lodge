import assert from 'node:assert/strict'
import test from 'node:test'
import { createRoomScheduler } from './scheduler.js'

const harness = ({ fail = false } = {}) => {
  const calls = { expired: [], completed: [], failed: [] }
  let claimed = false
  const event = { id: 'w1', roomId: 'r1', kind: 'approval', payload: { approvalId: 'a1' } }
  const store = {
    readRooms: () => [{ id: 'r1' }],
    claimWork: roomId => {
      if (claimed || roomId !== 'r1') return null
      claimed = true
      return event
    },
    completeWork: id => calls.completed.push(id),
    failWork: id => calls.failed.push(id),
  }
  const live = {
    handleWork: async item => {
      if (fail) throw new Error('nope')
      calls.expired.push({ roomId: item.roomId, kind: item.kind })
      return true
    },
  }
  return { scheduler: createRoomScheduler({ store, live, now: () => 2 }), calls }
}

test('a due work item is claimed once and handed to the room', async () => {
  const { scheduler, calls } = harness()
  await scheduler.tick()
  assert.deepEqual(calls.expired, [{ roomId: 'r1', kind: 'approval' }])
  assert.deepEqual(calls.completed, ['w1'])
  await scheduler.tick()
  assert.equal(calls.expired.length, 1)
})

test('an unhandled work kind is retried instead of being marked done', async () => {
  const calls = { completed: [], failed: [] }
  let claimed = false
  const event = { id: 'w2', roomId: 'r1', kind: 'unknown', payload: {} }
  const scheduler = createRoomScheduler({
    store: {
      readRooms: () => [{ id: 'r1' }],
      claimWork: () => {
        if (claimed) return null
        claimed = true
        return event
      },
      completeWork: id => calls.completed.push(id),
      failWork: id => calls.failed.push(id),
    },
    live: { handleWork: async () => false },
    now: () => 2,
  })
  await scheduler.tick()
  assert.deepEqual(calls.failed, ['w2'])
  assert.deepEqual(calls.completed, [])
})

test('a failed handler is retried instead of being dropped', async () => {
  const { scheduler, calls } = harness({ fail: true })
  await scheduler.tick()
  assert.deepEqual(calls.failed, ['w1'])
  assert.deepEqual(calls.completed, [])
})

test('a deferral is not a failure and is not marked done', async () => {
  const calls = { completed: [], failed: [] }
  let claimed = false
  const scheduler = createRoomScheduler({
    store: {
      readRooms: () => [{ id: 'r1' }],
      claimWork: () => {
        if (claimed) return null
        claimed = true
        return { id: 'w-busy', roomId: 'r1', kind: 'chat.resend', payload: {} }
      },
      completeWork: id => calls.completed.push(id),
      failWork: id => calls.failed.push(id),
    },
    live: { handleWork: async () => { throw Object.assign(new Error('成员还在跑'), { deferred: true }) } },
    now: () => 2,
  })
  await scheduler.tick()
  // 到点时间已经被处理器推后：既不算完成，也不算一次失败。
  assert.deepEqual(calls.completed, [])
  assert.deepEqual(calls.failed, [])
})

test('a work item that runs out of attempts leaves one message', async () => {
  const messages = []
  const scheduler = createRoomScheduler({
    store: {
      readRooms: () => [{ id: 'r1' }],
      claimWork: () => ({ id: 'w-dead', roomId: 'r1', kind: 'approval', payload: {} }),
      completeWork: () => {},
      failWork: () => ({ dead: true, attempts: 3 }),
      appendMessage: (roomId, message) => { messages.push({ roomId, ...message }) },
    },
    live: { handleWork: async () => { throw new Error('审批卡没能打开') } },
    now: () => 2,
  })
  await scheduler.tick()
  assert.equal(messages.length, 1)
  assert.match(messages[0].text, /有件事一直没做成：处理一件等你确认的事/)
  assert.match(messages[0].text, /审批卡没能打开/)
  assert.equal(messages[0].meta.kind, 'notice')
  assert.equal(messages[0].meta.show, true, '死信要进主时间线')
  assert.equal(messages[0].meta.deadLetter, true)
  assert.equal(messages[0].meta.workKind, 'approval')
  assert.equal(messages[0].meta.attempts, 3)
})

test('a lease reclaimed after max attempts leaves one message', async () => {
  const messages = []
  const scheduler = createRoomScheduler({
    store: {
      readRooms: () => [],
      reclaimWork: () => ({
        dead: [{
          id: 'w-dead',
          room_id: 'r1',
          kind: 'member.deliver',
          payload: JSON.stringify({ memberId: 'm1' }),
          attempts: 3,
          last_error: '成员还在忙',
        }],
      }),
      claimWork: () => null,
      appendMessage: (roomId, message) => { messages.push({ roomId, ...message }) },
    },
    live: { handleWork: async () => true },
    now: () => 2,
  })
  await scheduler.tick()
  assert.equal(messages.length, 1)
  assert.equal(messages[0].roomId, 'r1')
  assert.match(messages[0].text, /把一条消息送到m1/)
  assert.match(messages[0].text, /原因：成员还在忙/)
  assert.equal(messages[0].meta.target, 'm1')
})

test('overlapping ticks cannot claim a second item for the same room', async () => {
  let releaseCheck
  const gate = new Promise(resolve => { releaseCheck = resolve })
  let checks = 0
  let claims = 0
  const scheduler = createRoomScheduler({
    store: {
      readRooms: () => [{ id: 'r1' }],
      reclaimWork: () => ({ dead: [] }),
      claimWork: () => {
        claims += 1
        return null
      },
    },
    live: {
      checkIdle: async () => {
        checks += 1
        if (checks === 1) await gate
        return false
      },
      handleWork: async () => true,
    },
    now: () => 2,
  })
  const first = scheduler.tick()
  const second = scheduler.tick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(checks, 1, 'the room is reserved before the first await')
  releaseCheck()
  await Promise.all([first, second])
  assert.equal(claims, 1, 'the overlapping tick never claims for the held room')
})

test('one slow room does not block another room', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const events = {
    r1: { id: 'w1', roomId: 'r1', kind: 'approval', payload: {} },
    r2: { id: 'w2', roomId: 'r2', kind: 'approval', payload: {} },
  }
  const claimed = new Set()
  const completed = []
  const scheduler = createRoomScheduler({
    store: {
      readRooms: () => [{ id: 'r1' }, { id: 'r2' }],
      claimWork: roomId => {
        if (claimed.has(roomId)) return null
        claimed.add(roomId)
        return events[roomId]
      },
      completeWork: id => completed.push(id),
      failWork: () => {},
    },
    live: {
      handleWork: async item => {
        if (item.roomId === 'r1') await gate
        return true
      },
    },
    now: () => 2,
  })
  const tick = scheduler.tick()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(completed, ['w2'])
  release()
  await tick
  assert.deepEqual(completed.sort(), ['w1', 'w2'])
})

test('the scheduler asks live to surface idle rounds before claiming work', async () => {
  const checked = []
  const { createRoomScheduler } = await import('./scheduler.js')
  const scheduler = createRoomScheduler({
    store: {
      readRooms: () => [{ id: 'room-1' }],
      reclaimWork: () => ({ dead: [] }),
      claimWork: () => null,
    },
    live: {
      checkIdle: async room => { checked.push(room.id); return false },
      handleWork: async () => true,
    },
  })
  await scheduler.tick()
  assert.deepEqual(checked, ['room-1'])
})
