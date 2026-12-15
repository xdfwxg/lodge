import assert from 'node:assert/strict'
import test from 'node:test'
import { createStudioRuntime } from './runtime.js'

test('a slow stage writes one notice and stays quiet after that', async () => {
  const room = {
    id: 'room-slow',
    state: 'active',
    members: [],
    stages: [{ title: '实现', kind: 'deliverable', state: 'active', activatedAt: Date.now() - 9 * 60_000 }],
  }
  const messages = []
  const store = {
    readRoom: () => room,
    readMessages: () => messages,
    appendMessage: (roomId, message) => {
      const saved = { id: `m${messages.length + 1}`, ...message, meta: { ...(message.meta ?? {}) } }
      messages.push(saved)
      return saved
    },
    appendEvent: () => {},
  }
  const runtime = createStudioRuntime({
    store,
    engine: {},
    emit: () => {},
    ports: {},
    approvals: {},
    refreshRoom: () => {},
  })
  assert.equal(await runtime.checkSlow({}, room), true)
  assert.equal(messages.length, 1)
  assert.match(messages[0].text, /比预期慢/)
  assert.match(messages[0].text, /继续等/)
  // 同一阶段只报一次：下一条拍再问，不再写。
  assert.equal(await runtime.checkSlow({}, room), false)
  assert.equal(messages.length, 1)
})

test('a slow stage with a running executor asks it to submit first', async () => {
  const room = {
    id: 'room-steer',
    state: 'active',
    members: [{ id: 'worker', body: { ref: 'bot-worker' } }],
    busyMembers: ['worker'],
    stages: [{ title: '实现', kind: 'deliverable', state: 'active', activatedAt: Date.now() - 9 * 60_000 }],
  }
  const messages = []
  const store = {
    readRoom: () => room,
    readMessages: () => messages,
    readAssignments: () => [{ toMemberId: 'worker', reason: 'dispatch' }],
    appendMessage: (roomId, message) => {
      const saved = { id: `m${messages.length + 1}`, ...message, meta: { ...(message.meta ?? {}) } }
      messages.push(saved)
      return saved
    },
    appendEvent: () => {},
  }
  const interrupts = []
  const runtime = createStudioRuntime({
    store,
    engine: { interruptBot: async (ref, body) => { interrupts.push({ ref, body }) } },
    emit: () => {},
    ports: {},
    approvals: {},
    refreshRoom: () => {},
  })
  assert.equal(await runtime.checkSlow({}, room), true)
  // 先收成“没交回”，不是“失败”；下一回合只补交，验收员再提意见。
  assert.deepEqual(interrupts, [{ ref: 'bot-worker', body: { outcome: 'incomplete' } }])
  assert.match(messages[0].text, /先把现在的产物交回/)
  assert.deepEqual(messages[0].meta.steer, ['worker'])
  // 同一步只叫一次。
  assert.equal(await runtime.checkSlow({}, room), false)
  assert.equal(interrupts.length, 1)
})

test('slow stage does not interrupt an executor that is still making progress', async () => {
  const now = Date.now()
  const room = {
    id: 'room-progress',
    state: 'active',
    members: [{ id: 'worker', body: { ref: 'bot-worker' } }],
    busyMembers: ['worker'],
    stages: [{ title: '实现', kind: 'deliverable', state: 'active', activatedAt: now - 9 * 60_000 }],
  }
  const messages = [{ kind: 'activity', authorId: 'worker', ts: now - 10_000 }]
  const store = {
    readRoom: () => room,
    readMessages: () => messages,
    readAssignments: () => [{ toMemberId: 'worker', reason: 'dispatch' }],
    appendMessage: (roomId, message) => { messages.push({ id: `m${messages.length + 1}`, ...message }); return messages.at(-1) },
    appendEvent: () => {},
  }
  const interrupts = []
  const runtime = createStudioRuntime({
    store,
    engine: { interruptBot: async (ref, body) => { interrupts.push({ ref, body }) } },
    emit: () => {},
    ports: {},
    approvals: {},
    refreshRoom: () => {},
  })
  assert.equal(await runtime.checkSlow({}, room), true)
  assert.deepEqual(interrupts, [])
  assert.match(messages.at(-1).text, /还在继续做/)
  assert.deepEqual(messages.at(-1).meta.progressing, ['worker'])
  assert.equal(messages.at(-1).meta.steer, undefined)
})

test('a paused room stops counting stage time', async () => {
  const room = {
    id: 'room-paused',
    state: 'paused',
    members: [],
    stages: [{ title: '实现', kind: 'deliverable', state: 'active', activatedAt: Date.now() - 30 * 60_000 }],
  }
  const messages = []
  const events = []
  const store = {
    readRoom: () => room,
    readMessages: () => messages,
    appendMessage: () => {},
    appendEvent: (_roomId, type) => { events.push(type) },
  }
  const runtime = createStudioRuntime({
    store,
    engine: {},
    emit: () => {},
    ports: {},
    approvals: {},
    refreshRoom: () => {},
  })
  // 暂停之后不该再长出慢提示，更不该落超时卡。
  assert.equal(await runtime.checkSlow({}, room), false)
  assert.deepEqual(messages, [])
  assert.deepEqual(events, [])
})

test('a next action the reconciler cannot repair is recorded, not swallowed', async () => {
  const stage = { title: '实现', kind: 'deliverable', state: 'active', activatedAt: Date.now() }
  const room = {
    id: 'room-idle',
    state: 'active',
    members: [],
    stages: [stage],
    busyMembers: [],
    turnQueue: [],
    workRound: {
      id: 'round-1',
      status: 'active',
      stages: [stage],
      waits: [],
      updatedAt: Date.now() - 5 * 60_000,
    },
  }
  const events = []
  const store = {
    readRoom: () => room,
    readMessages: () => [],
    appendMessage: () => {},
    appendEvent: (_roomId, type, payload) => { events.push({ type, payload }) },
  }
  const runtime = createStudioRuntime({
    store,
    engine: {},
    emit: () => {},
    ports: {},
    approvals: {},
    refreshRoom: () => {},
  })
  let resumed = 0
  const entry = { turns: { resume: async () => { resumed += 1 } } }
  // 对账跑过了但房间还是没有任何下一步：不能 return true 把它当处理完。
  assert.equal(await runtime.checkSlow(entry, room), false)
  assert.equal(resumed, 1)
  assert.ok(events.some(event => event.type === 'room.next_action_missing'))
  assert.ok(events.some(event => event.type === 'room.next_action_unrepaired'))
})

test('two independent next steps at once are recorded as a platform conflict', async () => {
  const stage = { title: '实现', kind: 'deliverable', state: 'active', activatedAt: Date.now() }
  const room = {
    id: 'room-conflict',
    state: 'active',
    members: [],
    stages: [stage],
    busyMembers: ['worker'],
    pendingDecision: { status: 'open', stage: 0 },
    workRound: { id: 'round-1', status: 'active', stages: [stage], waits: [], updatedAt: Date.now() },
  }
  const events = []
  const store = {
    readRoom: () => room,
    readMessages: () => [],
    appendMessage: () => {},
    appendEvent: (_roomId, type, payload) => { events.push({ type, payload }) },
  }
  const runtime = createStudioRuntime({
    store,
    engine: {},
    emit: () => {},
    ports: {},
    approvals: {},
    refreshRoom: () => {},
  })
  assert.equal(await runtime.checkSlow({}, room), false)
  const conflict = events.find(event => event.type === 'room.next_action_conflict')
  assert.ok(conflict)
  assert.deepEqual([...conflict.payload.kinds].sort(), ['card', 'running'])
})

test('a reconciler that brings back a waiting fact is trusted', async () => {
  const stage = { title: '实现', kind: 'deliverable', state: 'active', activatedAt: Date.now() }
  const room = {
    id: 'room-repaired',
    state: 'active',
    members: [],
    stages: [stage],
    busyMembers: [],
    turnQueue: [],
    workRound: {
      id: 'round-1',
      status: 'active',
      stages: [stage],
      waits: [],
      updatedAt: Date.now() - 5 * 60_000,
    },
  }
  const events = []
  const store = {
    readRoom: () => room,
    readMessages: () => [],
    appendMessage: () => {},
    appendEvent: (_roomId, type, payload) => { events.push({ type, payload }) },
  }
  const runtime = createStudioRuntime({
    store,
    engine: {},
    emit: () => {},
    ports: {},
    approvals: {},
    refreshRoom: () => {},
  })
  const entry = {
    turns: {
      resume: async () => {
        // 续接发出了一拍等待：下一步回来了。
        room.workRound.waits = [{ kind: 'dispatch', stage: 0, deadline: Date.now() + 60_000 }]
      },
    },
  }
  assert.equal(await runtime.checkSlow(entry, room), true)
  assert.ok(events.some(event => event.type === 'room.next_action_missing'))
  assert.equal(events.some(event => event.type === 'room.next_action_unrepaired'), false)
})

test('a stage that hits its time budget stops the review, waits and running member', async () => {
  const now = Date.now()
  const stages = [{ title: '实现', kind: 'deliverable', state: 'active', activatedAt: now - 21 * 60_000 }]
  const waits = [
    { key: 'dispatch:0:worker', kind: 'dispatch', stage: 0, owner: 'worker', since: now, deadline: now + 60_000 },
    { key: 'review:0:verifier', kind: 'review', stage: 0, owner: 'verifier', since: now, deadline: now + 60_000 },
  ]
  const room = {
    id: 'room-timeout',
    roomType: 'studio',
    state: 'active',
    members: [
      { id: 'worker', body: { ref: 'bot-worker' } },
      { id: 'verifier', body: { ref: 'bot-verifier' } },
    ],
    busyMembers: ['worker'],
    stages,
    waits,
    workRound: { id: 'round-1', status: 'active', stages, waits, updatedAt: now },
  }
  const messages = []
  const events = []
  const store = {
    readRoom: () => room,
    readMessages: () => messages,
    appendMessage: (_roomId, message) => {
      const saved = { id: `m${messages.length + 1}`, ...message, meta: { ...(message.meta ?? {}) } }
      messages.push(saved)
      return saved
    },
    appendEvent: (_roomId, type, payload) => { events.push({ type, payload }) },
    updateRound: (_roomId, mutate) => {
      const change = mutate(room)
      if (change === null || change === undefined || change === false) return null
      room.workRound = { ...room.workRound, stages: room.stages, waits: room.waits, blocked: room.blocked }
      return room
    },
  }
  const interrupts = []
  const runtime = createStudioRuntime({
    store,
    engine: { interruptBot: async (ref, body) => { interrupts.push({ ref, body }) } },
    emit: () => {},
    ports: {},
    approvals: {},
    refreshRoom: () => {},
  })
  let dropped = 0
  const entry = { turns: { dropReview: () => { dropped += 1; return true }, resume: async () => {} } }
  assert.equal(await runtime.checkSlow(entry, room), true)
  assert.equal(room.blocked?.reason, 'timeout')
  assert.equal(dropped, 1)
  assert.deepEqual(interrupts, [{ ref: 'bot-worker', body: {} }])
  assert.deepEqual(room.waits, [])
  assert.deepEqual(room.workRound.waits, [])
  assert.equal(events.some(event => event.type === 'stage.budget_exceeded'), true)
})
