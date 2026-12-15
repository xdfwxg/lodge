import assert from 'node:assert/strict'
import test from 'node:test'
import { openRoomFromIntent } from './lodge.js'

const setup = () => {
  const room = { id: 'lodge', lodge: true, state: 'active', live: true, name: 'Lodge' }
  const appended = []
  const deps = {
    createRoom: async body => ({ ok: true, body: { room: { id: 'new-room', name: body.name } } }),
    appendMessage: (_roomId, message) => {
      appended.push(message)
      return { id: `m${appended.length}`, ...message }
    },
    emit: () => {},
    readRoom: () => room,
  }
  let created = null
  const createRoom = async body => {
    created = body
    return { ok: true, body: { room: { id: 'new-room', name: body.name } } }
  }
  return { deps: { ...deps, createRoom }, appended, created: () => created, room }
}

test('opening a room keeps the model goal instead of the last action phrase', async () => {
  const ctx = setup()
  const result = await openRoomFromIntent({
    deps: ctx.deps,
    room: ctx.room,
    text: '找人一起评',
    decision: {
      action: 'open',
      room: 'chat',
      goal: '一起评价短篇《开锁》哪里好、哪里要改',
      reply: '那开间聊天室，让几个人一起读。',
    },
  })
  assert.equal(result.ok, true)
  assert.equal(ctx.created().goal, '一起评价短篇《开锁》哪里好、哪里要改')
  assert.equal(ctx.created().roomType, 'chat')
  assert.equal(ctx.created().sourceRoomId, 'lodge')
  // 主持开房和界面建房同一条规则：合同由人看过再开始。
  assert.equal(ctx.created().approval, 'human')
  assert.deepEqual(ctx.appended.at(-1).meta, {
    openRoomId: 'new-room',
    openRoomName: ctx.created().name,
  })
  assert.match(ctx.appended.at(-1).text, /开好了/)
})

test('prepared attachments reuse the message’s input group instead of materializing twice', async () => {
  const ctx = setup()
  let materialized = 0
  ctx.deps.attachments = { materializeInputs: async () => { materialized += 1 } }
  const inputs = { groups: ['g-1'], files: [{ name: 'a.png', inputId: 'g-1', path: '/tmp/a.png', mime: 'image/png' }] }
  await openRoomFromIntent({
    deps: ctx.deps,
    room: ctx.room,
    text: '',
    attachments: [{ name: 'a.png', kind: 'image', mime: 'image/png', path: '/tmp/a.png' }],
    inputs,
    decision: { action: 'open', room: 'studio', goal: '把图里的按钮改小', reply: '' },
  })
  assert.equal(materialized, 0)
  assert.deepEqual(ctx.created().inputs, inputs)
  assert.match(ctx.created().goal, /<attached-image path="\/tmp\/a\.png"/)
})

test('a failed host open records the real reason instead of an optimistic promise', async () => {
  const ctx = setup()
  ctx.deps.createRoom = async () => ({ ok: false, code: 'conflict', error: '后台没连上' })
  const result = await openRoomFromIntent({
    deps: ctx.deps,
    room: ctx.room,
    text: '找人一起评',
    decision: { action: 'open', room: 'chat', goal: '一起评这篇小说', reply: '好，我开一间。' },
  })
  assert.equal(result.ok, false)
  assert.equal(ctx.appended.at(-1).text, '房间没开成：后台没连上')
  assert.doesNotMatch(ctx.appended.at(-1).text, /好，我开一间/)
})

test('an open intent without a goal falls back to the user text', async () => {
  const ctx = setup()
  await openRoomFromIntent({
    deps: ctx.deps,
    room: ctx.room,
    text: '写一个故事',
    decision: { action: 'open', room: 'studio', goal: '', reply: '' },
  })
  assert.equal(ctx.created().goal, '写一个故事')
  assert.equal(ctx.created().roomType, undefined)
})
