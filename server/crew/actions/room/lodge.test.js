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
  assert.deepEqual(ctx.appended.at(-1).meta, {
    openRoomId: 'new-room',
    openRoomName: ctx.created().name,
  })
  assert.match(ctx.appended.at(-1).text, /开好了/)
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
