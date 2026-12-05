import assert from 'node:assert/strict'
import test from 'node:test'
import { BEST_EFFORT, DURABLE, deliverSystem, handleMemberDelivery } from './system-delivery.js'

const busy = () => Object.assign(new Error('这一轮还在跑；先等它结束'), { status: 409 })

const harness = () => {
  const calls = { events: [], messages: [], queued: [], deferred: [] }
  const store = {
    appendEvent: (roomId, type, payload) => calls.events.push({ roomId, type, payload }),
    appendMessage: (roomId, message) => calls.messages.push({ roomId, message }),
    enqueueWork: item => { calls.queued.push(item); return { id: 'work-1' } },
    deferWork: (id, options) => calls.deferred.push({ id, ...options }),
  }
  return { calls, store }
}

test('a busy member queues a durable system message instead of dropping it', async () => {
  const { calls, store } = harness()
  const result = await deliverSystem({
    store,
    roomId: 'room-1',
    memberId: 'lead',
    text: '改一版',
    label: '方案修改提醒',
    send: async () => { throw busy() },
  })
  assert.equal(result.queued, true)
  assert.equal(calls.queued.length, 1)
  assert.equal(calls.queued[0].kind, 'member.deliver')
  assert.equal(calls.queued[0].payload.memberId, 'lead')
  assert.equal(calls.queued[0].payload.label, '方案修改提醒')
  assert.ok(calls.queued[0].availableAt > Date.now() - 1000)
  assert.equal(calls.events[0].type, 'delivery.queued')
})

test('a queued system message keeps one sendId across retries', async () => {
  const { calls, store } = harness()
  let attempted = null
  await deliverSystem({
    store,
    roomId: 'room-1',
    memberId: 'lead',
    text: '改一版',
    options: { sendId: 'fixed-system-1' },
    send: async (_memberId, _text, options) => {
      attempted = options
      throw busy()
    },
  })
  assert.equal(attempted.sendId, 'fixed-system-1', 'the caller-provided id wins')
  assert.equal(calls.queued[0].payload.options.sendId, 'fixed-system-1', 'the retry reuses it')

  // 没有显式 id 时生成一次，并随队列一起保存；重投不能换一个新 id。
  await deliverSystem({
    store,
    roomId: 'room-1',
    memberId: 'lead',
    text: '再改一版',
    send: async (_memberId, _text, options) => {
      attempted = options
      throw busy()
    },
  })
  assert.equal(typeof attempted.sendId, 'string')
  assert.equal(calls.queued[1].payload.options.sendId, attempted.sendId)
})

test('a best-effort message is dropped on busy with a fact, not a user-visible message', async () => {
  const { calls, store } = harness()
  const result = await deliverSystem({
    store,
    roomId: 'room-1',
    memberId: 'lead',
    text: '旁白',
    policy: BEST_EFFORT,
    send: async () => { throw busy() },
  })
  assert.equal(result.dropped, true)
  assert.equal(calls.queued.length, 0)
  assert.equal(calls.events[0].type, 'delivery.dropped')
  assert.equal(calls.messages.length, 0)
})

test('a non-busy failure is not swallowed by the delivery helper', async () => {
  const { store } = harness()
  await assert.rejects(() => deliverSystem({
    store,
    roomId: 'room-1',
    memberId: 'lead',
    text: '改一版',
    send: async () => { throw new Error('连接断了') },
  }), /连接断了/)
})

test('a queued delivery is retried; busy defers without consuming the attempt', async () => {
  const { calls, store } = harness()
  await assert.rejects(() => handleMemberDelivery({
    store,
    event: {
      id: 'work-1',
      roomId: 'room-1',
      createdAt: Date.now(),
      payload: { memberId: 'lead', text: '改一版', options: {}, label: '方案修改提醒' },
    },
    send: async () => { throw busy() },
  }), error => error.deferred === true)
  assert.equal(calls.deferred.length, 1)
  assert.equal(calls.messages.length, 0)
})

test('a delivery that never lands becomes a visible fact', async () => {
  const { calls, store } = harness()
  const done = await handleMemberDelivery({
    store,
    event: {
      id: 'work-1',
      roomId: 'room-1',
      createdAt: 0,
      payload: { memberId: 'lead', text: '改一版', options: {}, label: '方案修改提醒' },
    },
    send: async () => { throw new Error('连接断了') },
  })
  assert.equal(done, true)
  assert.match(calls.messages[0].message.text, /方案修改提醒没有送到/)
  assert.equal(calls.messages[0].message.meta.kind, 'notice')
  assert.equal(calls.messages[0].message.meta.show, true, '没送到要进主时间线')
  assert.equal(calls.messages[0].message.meta.deliveryFailed, true)
  assert.equal(calls.events[0].type, 'delivery.failed')
})

test('an expired delivery is dropped and recorded, not sent late', async () => {
  const { calls, store } = harness()
  const done = await handleMemberDelivery({
    store,
    event: {
      id: 'work-1',
      roomId: 'room-1',
      payload: { memberId: 'lead', text: '改一版', options: {}, expiresAt: 1000 },
    },
    send: async () => { throw new Error('不该走到发送') },
    now: 2000,
  })
  assert.equal(done, true)
  assert.equal(calls.events[0].type, 'delivery.expired')
})

test('a delivered message records the receipt', async () => {
  const { calls, store } = harness()
  let sent = null
  const done = await handleMemberDelivery({
    store,
    event: {
      id: 'work-1',
      roomId: 'room-1',
      payload: { memberId: 'lead', text: '改一版', options: { intent: 'decision' } },
    },
    send: async (memberId, text, options) => { sent = { memberId, text, options } },
  })
  assert.equal(done, true)
  assert.deepEqual(sent, { memberId: 'lead', text: '改一版', options: { intent: 'decision' } })
  assert.equal(calls.events[0].type, 'delivery.delivered')
})

test('the durable policy is the default', async () => {
  assert.equal(DURABLE, 'durable')
  const { calls, store } = harness()
  await deliverSystem({ store, roomId: 'room-1', memberId: 'lead', text: 'x', send: async () => { throw busy() } })
  assert.equal(calls.queued.length, 1)
})
