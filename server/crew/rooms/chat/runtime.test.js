import assert from 'node:assert/strict'
import test from 'node:test'
import { createChatRuntime } from './runtime.js'

const setup = () => {
  const answered = []
  const messages = []
  const room = {
    id: 'room-1',
    roomType: 'chat',
  }
  const strategy = createChatRuntime({
    store: {
      readRoom: () => room,
      appendMessage: (roomId, message) => messages.push(message),
      updateRoom: (_roomId, mutate) => {
        const changed = mutate(room)
        return changed === null ? null : room
      },
      updateRound: (_roomId, mutate) => {
        const changed = mutate(room)
        return changed === null ? null : room
      },
    },
    engine: {
      answerCard: async input => { answered.push(input); return { ok: true } },
    },
    emit: () => {},
    refreshRoom: async () => {},
  })
  return { strategy, answered, messages, room }
}

test('chat usage is written through the round, not the room', () => {
  const room = { id: 'room-1', roomType: 'chat' }
  const strategy = createChatRuntime({
    store: {
      readRoom: () => room,
      appendMessage: () => {},
      updateRoom: () => { throw new Error('usage 是轮次字段，必须走 updateRound') },
      updateRound: (_roomId, mutate) => {
        mutate(room)
        return room
      },
    },
    engine: { answerCard: async () => ({ ok: true }) },
    emit: () => {},
    refreshRoom: async () => {},
  })
  strategy.captureTurn({ roomId: 'room-1' }, {
    turn: { usage: { input: 10, output: 5, costUsd: 0.002 } },
  })
  assert.equal(room.usage.turns, 1)
  assert.equal(room.usage.costMicroUsd, 2000)
})

test('chat turns accumulate room usage without stage diagnostics', () => {
  const { strategy, room } = setup()
  strategy.captureTurn({ roomId: 'room-1' }, {
    turn: { usage: { input: 10, output: 5, costUsd: 0.002 } },
  })
  assert.equal(room.usage.costStatus, 'reported')
  assert.equal(room.usage.costMicroUsd, 2000)
  assert.equal(room.usage.turns, 1)
})

test('a chat turn wakes the reply waiter for its member', async () => {
  const room = {
    id: 'room-1',
    roomType: 'chat',
    members: [{ id: 'a', body: { ref: 'bot-a' } }],
    chatHost: { memberRef: 'host-ref' },
  }
  const strategy = createChatRuntime({
    store: {
      readRoom: () => room,
      appendMessage: () => {},
      updateRoom: () => null,
      updateRound: () => null,
    },
    engine: { answerCard: async () => ({ ok: true }) },
    emit: () => {},
    refreshRoom: async () => {},
  })
  const entry = { roomId: 'room-1' }
  strategy.create(entry, room)
  const waited = entry.chatSignals.wait({ match: message => message.memberId === 'a' })
  strategy.captureTurn(entry, { id: 'm1', authorRef: 'bot-a', turn: { reply: '这是发言。', turnId: 't1' } })
  const message = await waited.promise
  assert.equal(message.memberId, 'a')
  assert.equal(message.text, '这是发言。')
  assert.equal(message.messageId, 'm1')
})

test('an empty or stopped chat turn wakes the waiter as a miss instead of hanging', async () => {
  const room = {
    id: 'room-1',
    roomType: 'chat',
    members: [{ id: 'a', body: { ref: 'bot-a' } }],
    chatHost: { memberRef: 'host-ref' },
  }
  const strategy = createChatRuntime({
    store: {
      readRoom: () => room,
      appendMessage: () => {},
      updateRoom: () => null,
      updateRound: () => null,
    },
    engine: { answerCard: async () => ({ ok: true }) },
    emit: () => {},
    refreshRoom: async () => {},
  })
  const entry = { roomId: 'room-1' }
  strategy.create(entry, room)
  const turns = [
    { id: 'm1', authorRef: 'bot-a', turn: { reply: '', turnId: 't1', stopReason: 'completed' } },
    { id: 'm2', authorRef: 'bot-a', turn: { reply: '被打断的半句', turnId: 't2', stopReason: 'stopped' } },
    { id: 'm3', authorRef: 'bot-a', turn: { reply: '   ', turnId: 't3' } },
  ]
  for (const message of turns) {
    const waited = entry.chatSignals.wait({ match: () => true })
    strategy.captureTurn(entry, message)
    assert.equal(await waited.promise, null, '回合结束了就按“没回应”叫醒，不挂着')
    assert.equal(entry.chatSignals.size(), 0)
  }
})

test('a due chat work item resumes the round', async () => {
  const { strategy, room } = setup()
  room.state = 'active'
  room.chat = { running: true, round: 1 }
  const starts = []
  const entry = {
    roomId: 'room-1',
    chatRun: { isRunning: () => false, start: async (_room, options) => { starts.push(options) } },
  }
  assert.equal(await strategy.handleWork(entry, { kind: 'chat.round' }), true)
  assert.deepEqual(starts, [{ resume: true }])

  room.chat = { ...room.chat, running: false, phase: 'concluded' }
  assert.equal(await strategy.handleWork(entry, { kind: 'chat.round' }), true)
  assert.equal(starts.length, 1)
})

test('a queued chat round whose running marker never landed still starts', async () => {
  const { strategy, room } = setup()
  room.state = 'active'
  // 崩溃窗口：队列项已经写下，chat.running / round 还没来得及写。
  room.chat = { phase: 'discussing', turns: 0 }
  const starts = []
  const entry = {
    roomId: 'room-1',
    chatRun: { isRunning: () => false, start: async (_room, options) => { starts.push(options) } },
  }
  assert.equal(await strategy.handleWork(entry, { kind: 'chat.round', payload: { round: 1 } }), true)
  assert.deepEqual(starts, [{ resume: true }])
})

test('a stale or interrupted chat item is dropped', async () => {
  const { strategy, room } = setup()
  room.state = 'active'
  const starts = []
  const entry = {
    roomId: 'room-1',
    chatRun: { isRunning: () => false, start: async (_room, options) => { starts.push(options) } },
  }
  room.chat = { phase: 'discussing', round: 3, running: false }
  assert.equal(await strategy.handleWork(entry, { kind: 'chat.round', payload: { round: 2 } }), true)
  assert.equal(starts.length, 0, 'an old round item does not restart a newer round')

  room.chat = { phase: 'discussing', round: 2, running: false, interrupted: true }
  assert.equal(await strategy.handleWork(entry, { kind: 'chat.round', payload: { round: 2 } }), true)
  assert.equal(starts.length, 0, 'a round the user stopped does not resume itself')
})

test('chat allows read-only tools and denies write or exec', async () => {
  const { strategy, answered, messages } = setup()
  await strategy.permissionCard({ roomId: 'room-1' }, 'worker', {
    card: { action: 'read', requestId: 'p1', tool: 'Read' },
  }, { sessionRef: 'thread-1' })
  await strategy.permissionCard({ roomId: 'room-1' }, 'worker', {
    card: { action: 'exec', requestId: 'p2', tool: 'mcp__chrome-devtools__take_snapshot' },
  }, { sessionRef: 'thread-1' })
  await strategy.permissionCard({ roomId: 'room-1' }, 'worker', {
    card: { action: 'write', requestId: 'p3', tool: 'Write' },
  }, { sessionRef: 'thread-1' })
  await strategy.permissionCard({ roomId: 'room-1' }, 'worker', {
    card: { action: 'exec', requestId: 'p4', tool: 'mcp__chrome-devtools__click' },
  }, { sessionRef: 'thread-1' })
  assert.deepEqual(answered.map(item => item.behavior), ['allow', 'allow', 'deny', 'deny'])
  assert.match(messages[0].text, /只放行只读工具/)
})

test('resuming a running chat round really restarts it instead of a no-op', async () => {
  const { strategy, room } = setup()
  room.state = 'active'
  room.chat = { running: true, hostThinking: true, phase: 'discussing', round: 1 }
  const starts = []
  const entry = {
    roomId: 'room-1',
    chatRun: { isRunning: () => false, start: async (_room, options) => { starts.push(options) } },
  }
  await strategy.resume(entry)
  // 主持的“正在看”被摘掉，这一轮从已说过的位置接着跑。
  assert.equal(room.chat.hostThinking, false)
  assert.deepEqual(starts, [{ resume: true }])

  // 没有在跑的讨论：接回不另开一轮。
  room.chat = { ...room.chat, running: false }
  await strategy.resume(entry)
  assert.equal(starts.length, 1)

  // 已经在跑：不重复启动。
  room.chat = { ...room.chat, running: true }
  await strategy.resume({ ...entry, chatRun: { isRunning: () => true, start: async () => { starts.push({ duplicate: true }) } } })
  assert.equal(starts.length, 1)
})
