// 真实现场：主持在普通发消息这条路上决定开房，但平台只把决定原样返回，
// 谁也没去建。用户看到“我已经开了”，房间列表里却没有。
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRoundActions } from './round.js'

const setup = intent => {
  const room = { id: 'lodge', lodge: true, roomType: 'chat', state: 'active', live: true, name: 'Lodge', members: [] }
  const appended = []
  let created = null
  const actions = createRoundActions({
    store: { readRoom: () => room, readMessages: () => [] },
    live: { isAttached: () => true, busyReview: () => false },
    emit: () => {},
    readRoom: () => room,
    updateRound: () => null,
    appendMessage: (_roomId, message) => {
      appended.push(message)
      return { id: `m${appended.length}`, ...message }
    },
    createRoom: async body => {
      created = body
      return { ok: true, body: { room: { id: 'new-room', name: body.name } } }
    },
    messageHandlers: { chat: async () => ({ ok: true, body: { intent } }) },
  })
  return { actions, appended, created: () => created, room }
}

test('a host open decision on the normal message route really creates the room', async () => {
  const ctx = setup({
    action: 'open',
    room: 'studio',
    goal: '了解电视剧《兰香如故》的口碑和演员表现',
    reply: '开一间去做。',
  })
  const result = await ctx.actions.messages({
    roomId: 'lodge',
    room: ctx.room,
    readBody: async () => ({ text: '兰香如故电视剧怎么样' }),
  })
  assert.equal(result.ok, true)
  assert.equal(ctx.created().goal, '了解电视剧《兰香如故》的口碑和演员表现')
  assert.equal(ctx.created().sourceRoomId, 'lodge')
  assert.equal(ctx.created().roomType, undefined, '默认是工作室')
  assert.match(ctx.appended.at(-1).text, /开好了/)
  assert.deepEqual(ctx.appended.at(-1).meta, { openRoomId: 'new-room', openRoomName: ctx.created().name })
})

test('a plain reply on the normal route opens nothing', async () => {
  const ctx = setup({ action: 'reply', reply: '就是聊几句。' })
  const result = await ctx.actions.messages({
    roomId: 'lodge',
    room: ctx.room,
    readBody: async () => ({ text: '随便聊聊' }),
  })
  assert.equal(result.ok, true)
  assert.equal(ctx.created(), null)
  assert.equal(ctx.appended.length, 0)
})

test('a room whose budget is spent stops and asks instead of waking another model', async () => {
  const room = {
    id: 'r-budget',
    roomType: 'chat',
    state: 'active',
    live: true,
    members: [],
    budgetTokens: 1_000,
    usage: { tokens: { input: 900, output: 200 } },
  }
  const messages = []
  let handlerCalled = false
  const actions = createRoundActions({
    store: {
      readRoom: () => room,
      readMessages: () => messages,
      updateRoom: (_id, mutate) => {
        const next = structuredClone(room)
        if (mutate(next) === null) return null
        Object.assign(room, next)
        return room
      },
      appendMessage: (_roomId, message) => { messages.push(message); return message },
      appendEvent: () => {},
    },
    live: { isAttached: () => true, busyReview: () => false, send: async () => { throw new Error('不该再叫模型') } },
    emit: () => {},
    readRoom: () => room,
    updateRound: () => null,
    appendMessage: (_roomId, message) => { messages.push(message); return message },
    messageHandlers: {
      chat: async () => {
        handlerCalled = true
        return { ok: true, body: { intent: { action: 'reply', reply: '在。' } } }
      },
    },
  })
  const result = await actions.messages({
    roomId: room.id,
    room,
    readBody: async () => ({ text: '再聊聊' }),
  })
  assert.equal(result.ok, false)
  assert.match(result.error, /额度用完了/)
  assert.equal(handlerCalled, false, '额度用完时连主持都不该被叫醒')
  assert.equal(room.state, 'paused')
  assert.equal(room.pauseReason, 'budget')
  assert.equal(messages.at(-1).kind, 'system')
})

test('a studio whose first dispatch never started is resumed by a word', async () => {
  const appended = []
  const started = []
  const room = {
    id: 'room-studio',
    kind: 'room',
    roomType: 'studio',
    state: 'active',
    live: true,
    blocked: { stage: 0, reason: 'setup' },
    workRound: { id: 'round-1', status: 'active', plan: { stages: [] } },
    stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
    members: [],
  }
  const actions = createRoundActions({
    store: { readRoom: () => room, readMessages: () => [] },
    live: {
      isAttached: () => true,
      busyReview: () => false,
      startStage: async (value, index) => { started.push({ roomId: value.id, index }) },
    },
    emit: () => {},
    readRoom: () => room,
    updateRound: () => null,
    appendMessage: (_roomId, message) => {
      appended.push(message)
      return { id: `m${appended.length}`, ...message }
    },
  })
  const result = await actions.messages({
    roomId: room.id,
    room,
    readBody: async () => ({ text: '继续' }),
  })
  assert.equal(result.ok, true)
  // 不交给规划师：方案已经落库，只差一次派发；这一步重新开起来。
  assert.deepEqual(started, [{ roomId: room.id, index: 0 }])
  assert.equal(appended[0]?.text, '继续')
  assert.equal(appended[0]?.authorId, 'you')
})
