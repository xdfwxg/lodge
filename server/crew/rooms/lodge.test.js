import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ensureLodgeRoom } from './lodge.js'
import { LODGE_ROOM_ID } from '../../../shared/lodge.js'

test('an existing Lodge host receives the current host soul', async () => {
  const calls = []
  const existing = {
    id: LODGE_ROOM_ID,
    archivedAt: null,
    chatHost: { memberRef: 'bot-lodge' },
  }
  const store = { readRoom: () => existing }
  const engine = {
    patchMemberBot: async (id, payload) => calls.push({ id, payload }),
  }
  const room = await ensureLodgeRoom({
    store,
    engine,
    live: {},
    workspace: { root: () => '/tmp' },
  })
  assert.equal(room, existing)
  assert.equal(calls[0].id, 'bot-lodge')
  assert.match(calls[0].payload.soul, /问一次就够/)
  assert.match(calls[0].payload.soul, /能开工就开/)
  assert.match(calls[0].payload.soul, /分流/)
  assert.match(calls[0].payload.soul, /收束/)
})

test('a Lodge host missing from the base is replaced in place, keeping the room history', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lodge-repair-'))
  const messages = [{ id: 'old-1', kind: 'chat', authorId: 'you', text: '早上聊过的那句' }]
  let cleared = false
  let detached = false
  let current = {
    id: LODGE_ROOM_ID,
    archivedAt: null,
    chatHost: { memberRef: 'gone-bot', name: 'LodgeHostOld', displayName: 'Lodge' },
    chatRoom: { id: 'gone-room', sessionRef: 'gone-thread' },
  }
  const store = {
    readRoom: () => current,
    writeRoom: room => { current = room },
    deleteRoom: () => {
      cleared = true
      current = null
      return true
    },
    updateRoom: (id, mutate) => {
      const next = structuredClone(current)
      mutate(next)
      current = next
      return current
    },
    appendMessage: (id, message) => {
      messages.push(message)
      return { id: `m${messages.length}`, ...message }
    },
  }
  const engine = {
    // 真实现场：基座用中文回 404。判断只认状态码，不认这句话怎么说。
    patchMemberBot: async () => {
      throw Object.assign(new Error('base 404 /api/bots/gone-bot: {"error":"没有这个成员"}'), { status: 404 })
    },
    createMemberBot: async ({ name }) => ({ id: 'bot-new', name }),
    createRoom: async () => ({ id: 'base-room-new', sessionRef: 'thread-new' }),
    deleteRoom: async () => {},
    deleteMemberBot: async () => {},
  }
  let attached = null
  try {
    const room = await ensureLodgeRoom({
      store,
      engine,
      live: { attach: async value => { attached = value }, detach: () => { detached = true } },
      workspace: { root: () => root },
    })
    // 人写的话是产品真相：基座丢了通道，只换通道，不删记录。
    assert.equal(cleared, false)
    assert.deepEqual(messages.map(message => message.text), ['早上聊过的那句'])
    assert.equal(detached, true)
    assert.equal(room.id, LODGE_ROOM_ID)
    assert.equal(room.chatHost.memberRef, 'bot-new')
    assert.equal(room.chatRoom.id, 'base-room-new')
    assert.equal(attached?.chatRoom?.id, 'base-room-new')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a base that is merely unreachable keeps the local Lodge room', async () => {
  // 连不上不是“基座里没有这位主持”：这时清掉本地记录，会把还能用的房间和对话一起丢掉。
  let cleared = false
  const existing = {
    id: LODGE_ROOM_ID,
    archivedAt: null,
    chatHost: { memberRef: 'bot-lodge' },
    chatRoom: { id: 'room-lodge-base', sessionRef: 'thread-lodge' },
  }
  const store = {
    readRoom: () => existing,
    deleteRoom: () => { cleared = true; return true },
    updateRoom: (id, mutate) => mutate({ ...existing }),
    appendMessage: () => {},
  }
  const engine = {
    patchMemberBot: async () => { throw new Error('fetch failed') },
  }
  const room = await ensureLodgeRoom({ store, engine, live: {}, workspace: { root: () => '/tmp' } })
  assert.equal(cleared, false)
  assert.equal(room, existing)
})

test('a Lodge group missing from the base is repaired even when the host still exists', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lodge-group-repair-'))
  let current = {
    id: LODGE_ROOM_ID,
    archivedAt: null,
    chatHost: { memberRef: 'bot-lodge', name: 'LodgeHostOld', displayName: 'Lodge' },
    chatRoom: { id: 'gone-group', sessionRef: 'gone-thread' },
  }
  const store = {
    readRoom: () => current,
    updateRoom: (id, mutate) => {
      const next = structuredClone(current)
      mutate(next)
      current = next
      return current
    },
    appendMessage: () => ({ id: 'm1' }),
  }
  const engine = {
    // 主持还在，群聊被基座丢了。
    patchMemberBot: async () => {},
    rooms: async () => [],
    createMemberBot: async ({ name }) => ({ id: 'bot-new', name }),
    createRoom: async () => ({ id: 'base-room-new', sessionRef: 'thread-new' }),
    deleteRoom: async () => {},
    deleteMemberBot: async () => {},
  }
  let detached = false
  let attached = null
  try {
    const room = await ensureLodgeRoom({
      store,
      engine,
      live: { attach: async value => { attached = value }, detach: () => { detached = true } },
      workspace: { root: () => root },
    })
    assert.equal(detached, true)
    assert.equal(room.chatRoom.id, 'base-room-new')
    assert.equal(room.chatHost.memberRef, 'bot-new')
    assert.equal(attached?.chatRoom?.id, 'base-room-new')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
