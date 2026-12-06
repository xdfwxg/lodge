import assert from 'node:assert/strict'
import test from 'node:test'
import { createMessageProjector } from './projection.js'
import { createMemberSync } from './sync.js'
import { withAssignments } from '../../testing/room.js'

test('an engine-level member error pauses the room and marks its assignment failed', async () => {
  let room = {
    id: 'room-1',
    state: 'active',
    roomType: 'studio',
    members: [
      { "id": "worker", "role": "worker", "name": "执行者", "roleKind": "executor", body: {"kind":"base","ref":"bot-w","name":"执行者"} },
    ],
    hiddenBaseMessages: [],
    stages: [{
      title: 'impl',
      kind: 'deliverable',
      state: 'active',
    }],
  }
  const messages = []
  const store = withAssignments({
    readRoom: () => room,
    updateRoom: (_id, mutate) => {
      const next = structuredClone(room)
      const result = mutate(next)
      if (result === null) return null
      room = next
      return room
    },
    upsertMessage: message => messages.push(message),
    appendMessage: (_id, message) => messages.push(message),
  })
  store.writeAssignment({
    id: 'as-1',
    roomId: 'room-1',
    stageIndex: 0,
    fromMemberId: 'lead',
    toMemberId: 'worker',
    reason: 'dispatch',
    brief: {},
    context: { parallel: true },
  })
  const projector = createMessageProjector({ store })
  const sync = createMemberSync({
    store,
    engine: {
      history: async () => ({
        messages: [{ id: 'a1', kind: 'activity', ok: false, authorRef: 'bot-w', text: 'error: 429 {"type":"rate_limit_error","message":"余额不足或无可用资源包"}' }],
      }),
    },
    projector,
  })
  const entry = {
    roomId: 'room-1',
    members: new Map([['worker', { sessionRef: 's' }]]),
    syncing: new Set(),
    turns: { trackTool: () => {}, captureTurn: () => {} },
  }
  await sync.syncMember(entry, 'worker')
  assert.equal(room.state, 'paused')
  assert.equal(room.pauseReason, 'member_error')
  assert.equal(room.memberError.memberId, 'worker')
  assert.equal(room.memberError.kind, 'quota')
  assert.equal(store.readAssignment('as-1').closeReason, 'failed')
  assert.match(messages.at(-1).text, /模型额度用完了/)
  assert.match(messages.at(-1).text, /点“继续”/)
  assert.equal(messages.some(message => /recent-work/.test(message.text ?? '')), false)
})

test('a member-lane message with an unknown author still belongs to that member', async () => {
  let room = {
    id: 'room-1',
    state: 'active',
    roomType: 'studio',
    members: [
      { id: 'worker', role: 'worker', name: '执行者', roleKind: 'executor', body: { kind: 'base', ref: 'bot-w', name: '执行者' } },
    ],
    hiddenBaseMessages: [],
  }
  const messages = []
  const store = withAssignments({
    readRoom: () => room,
    updateRoom: () => room,
    upsertMessage: message => messages.push(message),
    appendMessage: (_id, message) => messages.push(message),
  })
  const projector = createMessageProjector({ store })
  const sync = createMemberSync({
    store,
    engine: {
      history: async () => ({
        messages: [{ id: 'a1', kind: 'activity', ok: true, authorRef: 'sandbox-audit', text: 'bash', tool: { name: 'bash' } }],
      }),
    },
    projector,
  })
  const entry = {
    roomId: 'room-1',
    members: new Map([['worker', { sessionRef: 's' }]]),
    syncing: new Set(),
    turns: { trackTool: () => {}, captureTurn: () => {} },
  }
  await sync.syncMember(entry, 'worker')
  assert.equal(messages.at(-1).authorId, 'worker')
})

test('ordinary activity is not treated as an engine failure', async () => {
  let room = {
    id: 'room-1',
    state: 'active',
    roomType: 'studio',
    members: [
      { "id": "worker", "role": "worker", "name": "执行者", "roleKind": "executor", body: {"kind":"base","ref":"bot-w","name":"执行者"} },
    ],
    hiddenBaseMessages: [],
    stages: [{ title: 'impl', kind: 'deliverable', state: 'active' }],
  }
  const store = withAssignments({
    readRoom: () => room,
    updateRoom: (_id, mutate) => {
      const next = structuredClone(room)
      mutate(next)
      room = next
      return room
    },
    upsertMessage: () => {},
    appendMessage: () => {},
  })
  const projector = createMessageProjector({ store })
  const sync = createMemberSync({
    store,
    engine: {
      history: async () => ({
        messages: [{ id: 'a1', kind: 'activity', ok: true, authorRef: 'bot-w', text: 'Bash' }],
      }),
    },
    projector,
  })
  const entry = {
    roomId: 'room-1',
    members: new Map([['worker', { sessionRef: 's' }]]),
    syncing: new Set(),
    turns: { trackTool: () => {}, captureTurn: () => {} },
  }
  await sync.syncMember(entry, 'worker')
  assert.equal(room.state, 'active')
})

test('a private thread reply is not projected twice into the room', async () => {
  const room = {
    id: 'room-1',
    state: 'active',
    roomType: 'studio',
    members: [
      { "id": "worker", "role": "worker", "name": "执行者", "roleKind": "executor", body: {"kind":"base","ref":"bot-w","name":"执行者"} },
    ],
    hiddenBaseMessages: [],
    stages: [{ title: 'impl', kind: 'deliverable', state: 'active' }],
  }
  const messages = []
  const captured = []
  const store = withAssignments({
    readRoom: () => room,
    readMessages: () => messages,
    upsertMessage: message => messages.push(message),
    appendMessage: (_id, message) => messages.push(message),
  })
  const sync = createMemberSync({
    store,
    engine: {
      history: async () => ({
        messages: [
          { id: 't1', kind: 'text', role: 'agent', authorRef: 'bot-w', text: '同一条回答' },
          { id: 'u1', kind: 'turn', authorRef: 'bot-w', turn: { turnId: 'turn-1', reply: '同一条回答' } },
        ],
      }),
    },
    projector: { toStored: () => { throw new Error('private text must not be projected') } },
  })
  const entry = {
    roomId: 'room-1',
    members: new Map([['worker', { sessionRef: 's' }]]),
    syncing: new Set(),
    turns: { trackTool: () => {}, captureTurn: turn => captured.push(turn) },
  }
  await sync.syncMember(entry, 'worker')
  assert.deepEqual(messages, [])
  assert.deepEqual(captured.map(turn => turn.turnId), ['turn-1'])
})
