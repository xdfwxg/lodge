import assert from 'node:assert/strict'
import test from 'node:test'
import { createServiceChat } from './service.js'
import { MENTION_ALL } from '../../../../shared/mentions.js'

const setup = () => {
  let current = {
    id: 'room-chat',
    kind: 'room',
    roomType: 'chat',
    state: 'active',
    live: true,
    usage: { costMicroUsd: 0, budgetMicroUsd: 0 },
    chat: {
      round: 1,
      phase: 'concluded',
      turns: 6,
      conclusionId: 'c-1',
      running: false,
      speaker: '',
      note: '',
    },
  }
  const messages = []
  const others = new Map()
  const calls = []
  const sent = []
  let intent = { action: 'reply', reply: '我在。', speakers: [] }
  let readIntent = async () => intent
  const store = {
    readMessages: () => messages,
    readRoom: id => (id === current.id ? current : (others.get(id) ?? null)),
    updateRoom: (id, mutate) => {
      const next = structuredClone(current)
      if (mutate(next) === null) return null
      current = next
      return current
    },
    appendMessage: (id, message) => {
      const stored = { id: `m-${messages.length + 1}`, seq: messages.length + 1, ...message }
      messages.push(stored)
      return stored
    },
  }
  const chat = createServiceChat({
    store,
    live: {
      isAttached: () => true,
      hostIntent: async () => readIntent(),
      continueChat: async (room, note, options = {}) => {
        calls.push({
          roomId: room.id,
          note,
          ...(Array.isArray(options.speakerIds) ? { speakers: options.speakerIds } : {}),
          ...(options.resume === true ? { resume: true } : {}),
        })
      },
      send: async (roomId, text, options = {}) => {
        sent.push({ roomId, text, ...options })
      },
    },
    emit: () => {},
  })
  return {
    chat,
    room: () => current,
    messages,
    calls,
    sent,
    addRoom: room => { others.set(room.id, room) },
    setIntent: next => { intent = next },
    setHostIntent: next => { readIntent = next },
  }
}

test('a concluded chat starts another round without asking for confirmation', async () => {
  const ctx = setup()
  const result = ctx.chat.continue(ctx.room(), { note: '还缺反方观点' })
  assert.equal(result.ok, true)
  assert.equal(ctx.room().chat.round, 2)
  assert.equal(ctx.room().chat.running, true)
  assert.equal(ctx.room().chat.phase, 'discussing')
  assert.equal(ctx.room().chat.conclusionId, null)
  assert.equal(ctx.messages.at(-1).kind, 'chat_rework')
  assert.equal(ctx.messages.at(-1).text, '还缺反方观点')
  assert.deepEqual(ctx.calls, [{ roomId: 'room-chat', note: '还缺反方观点' }])
})

test('a restored chat room can continue from its conclusion', () => {
  const ctx = setup()
  // 归档会留下 stopped，恢复后是 idle；人主动继续不应该再被状态挡住。
  ctx.room().state = 'idle'
  const result = ctx.chat.continue(ctx.room(), { note: '恢复后继续' })
  assert.equal(result.ok, true)
  assert.equal(ctx.room().chat.round, 2)
  assert.equal(ctx.room().chat.running, true)
})

test('a restored interrupted chat can resume the same round', () => {
  const ctx = setup()
  ctx.room().state = 'idle'
  ctx.room().chat = {
    ...ctx.room().chat,
    phase: 'discussing',
    running: false,
    interrupted: true,
    turns: 2,
    conclusionId: null,
  }
  const result = ctx.chat.restart(ctx.room(), {})
  assert.equal(result.ok, true)
  assert.equal(ctx.room().chat.running, true)
  assert.equal(ctx.room().chat.turns, 2)
})

test('a chat round is refused when the room budget is used up, and the room stops to ask', () => {
  const ctx = setup()
  ctx.room().usage = { costMicroUsd: 500, costStatus: 'reported' }
  ctx.room().budgetMicroUsd = 500
  const result = ctx.chat.continue(ctx.room(), { note: '再来一轮' })
  assert.equal(result.ok, false)
  assert.match(result.error, /额度用完了/)
  // 停是房间的状态：灵动岛、侧栏和输入框说的是同一件事，不是只回一句错误。
  assert.equal(ctx.room().state, 'paused')
  assert.equal(ctx.room().pauseReason, 'budget')
  assert.equal(ctx.messages.at(-1).kind, 'system')
  assert.match(ctx.messages.at(-1).text, /额度用完了/)
  assert.deepEqual(ctx.calls, [])
})

test('a host reply answers without reopening the room', async () => {
  const ctx = setup()
  ctx.setIntent({ action: 'reply', reply: '我在，先说你的判断。', speakers: [] })
  const result = await ctx.chat.input(ctx.room(), { note: '你怎么看？' })
  assert.equal(result.ok, true)
  assert.equal(ctx.room().chat.phase, 'concluded')
  assert.equal(ctx.messages.at(-1).kind, 'chat')
  assert.equal(ctx.messages.at(-1).authorId, 'lodge')
  assert.equal(ctx.messages.at(-1).text, '我在，先说你的判断。')
  assert.deepEqual(ctx.calls, [])
})

test('a focus pointer opens nothing and leaves the target untouched', async () => {
  const ctx = setup()
  const target = { id: 'room-target', name: '改结尾', roomType: 'studio', state: 'active' }
  ctx.addRoom(target)
  ctx.setIntent({ action: 'focus', roomId: 'room-target', reply: '去看看改结尾。', speakers: [] })
  const result = await ctx.chat.input(ctx.room(), { note: '带我去改结尾' })
  assert.equal(result.ok, true)
  const message = ctx.messages.at(-1)
  assert.equal(message.kind, 'chat')
  assert.equal(message.authorId, 'lodge')
  assert.equal(message.text, '去看看改结尾。')
  assert.deepEqual(message.meta, {
    openRoomId: 'room-target',
    openRoomName: '改结尾',
    chiefAction: 'focus',
  })
  // 指路只写给主房间看，目标房间和讨论都没有被推动。
  assert.deepEqual(target, { id: 'room-target', name: '改结尾', roomType: 'studio', state: 'active' })
  assert.deepEqual(ctx.calls, [])
})

test('a focus pointer to a room that is gone leaves a plain reply', async () => {
  const ctx = setup()
  ctx.setIntent({ action: 'focus', roomId: 'room-gone', reply: '去看看。', speakers: [] })
  const result = await ctx.chat.input(ctx.room(), { note: '带我去那个房间' })
  assert.equal(result.ok, true)
  const message = ctx.messages.at(-1)
  assert.equal(message.text, '去看看。')
  assert.equal(message.meta, undefined)
})

test('a restored room is focusable, an archived one is not', async () => {
  const ctx = setup()
  ctx.addRoom({ id: 'room-restored', name: '恢复的房', roomType: 'chat', state: 'active', archivedAt: null })
  ctx.addRoom({ id: 'room-archived', name: '归档的房', roomType: 'chat', state: 'idle', archivedAt: 1 })
  ctx.setIntent({ action: 'focus', roomId: 'room-restored', speakers: [] })
  await ctx.chat.input(ctx.room(), { note: '去恢复的房' })
  assert.equal(ctx.messages.at(-1).meta?.openRoomId, 'room-restored')
  ctx.setIntent({ action: 'focus', roomId: 'room-archived', speakers: [] })
  await ctx.chat.input(ctx.room(), { note: '去归档的房' })
  assert.equal(ctx.messages.at(-1).meta, undefined)
})

test('a host round reopens with the speakers it named', async () => {
  const ctx = setup()
  ctx.room().members = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  ctx.setIntent({ action: 'round', reply: '我请三位说说。', speakers: ['a', 'b', 'c'] })
  const result = await ctx.chat.input(ctx.room(), { note: '大家怎么看？' })
  assert.equal(result.ok, true)
  assert.equal(ctx.room().state, 'active')
  assert.equal(ctx.room().chat.round, 2)
  assert.deepEqual(ctx.calls, [{ roomId: 'room-chat', note: '大家怎么看？', speakers: ['a', 'b', 'c'] }])
  assert.equal(ctx.messages.at(-1).authorId, 'lodge')
  assert.equal(ctx.messages.at(-1).text, '我请三位说说。')
})

test('the host pending state is visible while it reads the input', async () => {
  const ctx = setup()
  let release
  const intent = new Promise(resolve => { release = resolve })
  ctx.setHostIntent(async () => intent)
  const pending = ctx.chat.input(ctx.room(), { note: '你在吗？' })
  await Promise.resolve()
  assert.equal(ctx.room().chat.hostThinking, true)
  release({ action: 'reply', reply: '在。', speakers: [] })
  const result = await pending
  assert.equal(result.ok, true)
  assert.equal(ctx.room().chat.hostThinking, false)
})

test('an interrupted discussion resumes the same round from its spoken turns', () => {
  const ctx = setup()
  ctx.room().chat = { ...ctx.room().chat, phase: 'discussing', running: false, interrupted: true, turns: 2, conclusionId: null }
  const result = ctx.chat.restart(ctx.room(), {})
  assert.equal(result.ok, true)
  assert.equal(ctx.room().chat.running, true)
  assert.equal(ctx.room().chat.interrupted, false)
  assert.equal(ctx.room().chat.turns, 2)
  assert.equal(ctx.room().chat.phase, 'discussing')
  assert.equal(ctx.messages.at(-1).text, '接着这一轮继续，已经说过的话都还在。')
  assert.deepEqual(ctx.calls, [{ roomId: 'room-chat', note: '', resume: true }])
})

test('restart refuses when the room has already concluded', () => {
  const ctx = setup()
  const result = ctx.chat.restart(ctx.room(), {})
  assert.equal(result.ok, false)
  assert.match(result.error, /没有可恢复/)
})

test('a message without a mention goes to the host', async () => {
  const ctx = setup()
  ctx.room().members = [{ id: 'a', name: '甲' }]
  ctx.setIntent({ action: 'reply', reply: '我在。', speakers: [] })
  const result = await ctx.chat.handleMessage(ctx.room(), { text: '你怎么看？', mentions: [] })
  assert.equal(result.ok, true)
  assert.equal(ctx.room().chat.phase, 'concluded')
  assert.deepEqual(ctx.messages.map(message => [message.authorId, message.text]), [
    ['you', '你怎么看？'],
    ['lodge', '我在。'],
  ])
  assert.deepEqual(ctx.sent, [])
})

test('typing 继续 resumes an interrupted chat round without asking the host', async () => {
  const ctx = setup()
  ctx.room().chat = { ...ctx.room().chat, phase: 'discussing', running: false, interrupted: true }
  const result = await ctx.chat.handleMessage(ctx.room(), { text: '继续', mentions: [] })
  assert.equal(result.ok, true)
  assert.equal(ctx.room().chat.running, true)
  assert.equal(ctx.room().chat.interrupted, false)
  // “继续”是命令，不是一条聊天内容，不写进时间线。
  assert.equal(ctx.messages.some(message => message.text === '继续'), false)
  assert.deepEqual(ctx.calls.at(-1), { roomId: 'room-chat', note: '', resume: true })
})

test('@everyone opens a round when the room is open', async () => {
  const ctx = setup()
  ctx.room().members = [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }]
  const result = await ctx.chat.handleMessage(ctx.room(), { text: '大家聊聊', mentions: [MENTION_ALL] })
  assert.equal(result.ok, true)
  assert.equal(ctx.messages[0].authorId, 'you')
  assert.equal(ctx.messages[0].text, '大家聊聊')
  assert.equal(ctx.messages.filter(message => message.authorId === 'you').length, 1)
  assert.deepEqual(ctx.calls, [{ roomId: 'room-chat', note: '大家聊聊', speakers: ['a', 'b'] }])
})

test('a host-opened round does not write the user message twice', async () => {
  const ctx = setup()
  ctx.room().members = [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }]
  ctx.setIntent({ action: 'round', reply: '那就开一轮。', speakers: ['a', 'b'] })
  const result = await ctx.chat.handleMessage(ctx.room(), { text: '直接让大家说说', mentions: [] })
  assert.equal(result.ok, true)
  assert.deepEqual(ctx.messages.map(message => [message.authorId, message.text]), [
    ['you', '直接让大家说说'],
    ['lodge', '那就开一轮。'],
  ])
})

test('@everyone waits while a round is already running', async () => {
  const ctx = setup()
  ctx.room().members = [{ id: 'a', name: '甲' }]
  ctx.room().chat = { ...ctx.room().chat, phase: 'discussing' }
  const result = await ctx.chat.handleMessage(ctx.room(), { text: '大家聊聊', mentions: [MENTION_ALL] })
  assert.equal(result.ok, false)
  assert.match(result.error, /等结论/)
})

test('a named member gets the message directly in open chat', async () => {
  const ctx = setup()
  ctx.room().members = [{ id: 'a', name: '甲' }]
  const result = await ctx.chat.handleMessage(ctx.room(), { text: '甲，你看呢', mentions: ['a'] })
  assert.equal(result.ok, true)
  // live.send 自己会把人的话回显进房间；这里不能再预写一条，否则同一句存两次。
  assert.equal(ctx.messages.length, 0)
  assert.deepEqual(ctx.sent, [{
    roomId: 'room-chat',
    text: '甲，你看呢',
    mentions: ['a'],
    meta: { direct: ['甲'] },
  }])
})

test('a muted member is not woken by a direct mention', async () => {
  const ctx = setup()
  ctx.room().members = [{ id: 'a', name: '甲' }]
  ctx.room().chat = { ...ctx.room().chat, mutedIds: ['a'] }
  const result = await ctx.chat.handleMessage(ctx.room(), { text: '甲，你看呢', mentions: ['a'] })
  assert.equal(result.ok, true)
  assert.deepEqual(ctx.sent, [])
  assert.equal(ctx.messages[0].authorId, 'you')
  assert.equal(ctx.messages.at(-1).authorId, 'lodge')
})

test('a mention outside tonight’s cast goes to the host, not the member', async () => {
  const ctx = setup()
  ctx.room().members = [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }]
  ctx.room().chat = { ...ctx.room().chat, castIds: ['b'] }
  const result = await ctx.chat.handleMessage(ctx.room(), { text: '甲，你看呢', mentions: ['a'] })
  assert.equal(result.ok, true)
  assert.deepEqual(ctx.sent, [])
})

test('a named member waits while a round is running', async () => {
  const ctx = setup()
  ctx.room().members = [{ id: 'a', name: '甲' }]
  ctx.room().chat = { ...ctx.room().chat, phase: 'discussing' }
  const result = await ctx.chat.handleMessage(ctx.room(), { text: '甲，你看呢', mentions: ['a'] })
  assert.equal(result.ok, false)
  assert.match(result.error, /等结束再点名/)
  assert.deepEqual(ctx.sent, [])
  // 被拒绝的点名不落幽灵消息：没送出去的话不能先出现在房间里。
  assert.equal(ctx.messages.length, 0)
})
