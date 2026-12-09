import assert from 'node:assert/strict'
import test from 'node:test'
import { createRoundActions } from './round.js'

const setup = (roomOver = {}) => {
  let room = {
    id: 'room-1',
    roomType: 'studio',
    state: 'active',
    policy: { network: 'proxy' },
    boundary: { sites: ['github.com'], amendments: [] },
    ...roomOver,
  }
  const messages = []
  const events = []
  const apply = (id, mutate) => {
    const next = structuredClone(room)
    const change = mutate(next)
    if (change === null || change === undefined || change === false) return null
    room = next
    return room
  }
  const actions = createRoundActions({
    store: { updateRoom: apply, readRoom: () => room },
    readRoom: () => room,
    appendMessage: (id, message) => messages.push(message),
    updateRound: (id, mutate) => apply(id, mutate),
    emit: (kind, value) => events.push({ kind, value }),
  })
  return { actions, room: () => room, messages, events }
}

const body = value => async () => value

test('allowing a site adds it to the room boundary with its reason', async () => {
  const ctx = setup()
  const result = await ctx.actions['allow-site']({
    room: ctx.room(),
    readBody: body({ host: 'Docs.Example.com', reason: '要查 API 文档' }),
  })
  assert.equal(result.ok, true)
  const room = ctx.room()
  assert.deepEqual(room.egressSites, ['docs.example.com'])
  assert.deepEqual(room.egressAmendments, [
    { host: 'docs.example.com', reason: '要查 API 文档', at: room.egressAmendments[0].at },
  ])
  // 这一轮的边界卡同步更新：历史和清单都在上面。
  assert.ok(room.boundary.sites.includes('docs.example.com'))
  assert.equal(room.boundary.amendments.length, 1)
  assert.deepEqual(ctx.messages.at(-1).meta, { kind: 'egress_amended', host: 'docs.example.com' })
})

test('the same host is not added twice, but the reasons stay as history', async () => {
  const ctx = setup({ egressSites: ['docs.example.com'], egressAmendments: [{ host: 'docs.example.com', reason: '第一次', at: 1 }] })
  await ctx.actions['allow-site']({ room: ctx.room(), readBody: body({ host: 'docs.example.com', reason: '第二次' }) })
  const room = ctx.room()
  assert.deepEqual(room.egressSites, ['docs.example.com'])
  assert.equal(room.egressAmendments.length, 2)
})

test('a bad host, a missing reason and a chat room are refused', async () => {
  const ctx = setup()
  const badHost = await ctx.actions['allow-site']({ room: ctx.room(), readBody: body({ host: 'https://example.com', reason: '理由' }) })
  assert.equal(badHost.ok, false)
  const noReason = await ctx.actions['allow-site']({ room: ctx.room(), readBody: body({ host: 'example.com' }) })
  assert.equal(noReason.ok, false)
  const chat = setup({ roomType: 'chat' })
  const refused = await chat.actions['allow-site']({ room: chat.room(), readBody: body({ host: 'example.com', reason: '理由' }) })
  assert.equal(refused.ok, false)
  assert.equal(ctx.messages.length, 0, '被拒绝时不留下边界修改')
})

test('an active round boundary gets the allowed site', async () => {
  const round = { id: 'round-1', boundary: { sites: ['github.com'], amendments: [] } }
  let room = {
    id: 'room-1',
    roomType: 'studio',
    state: 'active',
    policy: { network: 'proxy' },
    workRound: round,
    boundary: round.boundary,
  }
  const store = {
    readRoom: () => room,
    updateRoom: (_id, mutate) => {
      const next = structuredClone(room)
      const change = mutate(next)
      if (change === null || change === undefined || change === false) return null
      room = next
      return room
    },
    updateRound: (_id, mutate) => {
      const next = structuredClone(round)
      const change = mutate(next)
      if (change === null || change === undefined || change === false) return null
      Object.assign(round, next)
      room = { ...room, workRound: round, boundary: round.boundary }
      return room
    },
  }
  const actions = createRoundActions({ store, readRoom: () => room, appendMessage: () => {}, emit: () => {} })
  await actions['allow-site']({
    room,
    readBody: body({ host: 'docs.example.com', reason: '要查 API 文档' }),
  })
  assert.ok(round.boundary.sites.includes('docs.example.com'))
})
