import assert from 'node:assert/strict'
import test from 'node:test'
import { createAdminActions } from './admin.js'

const setup = (over, {
  retireRoomBots = async () => {},
  patches = [],
  patchMemberBot = async (ref, input) => { patches.push({ ref, input }) },
  health = async () => ({ ok: true, networkModes: ['proxy', 'model', 'none'] }),
  readMessages = () => [],
  readWorkRounds = () => [],
  attachments = null,
  workspace = null,
  updateRoom = null,
} = {}) => {
  let room = {
    id: 'room-1',
    name: '一间房',
    state: 'active',
    live: false,
    archivedAt: null,
    activeRoundId: null,
    workRound: { status: 'stopped' },
    ...over,
  }
  const stopped = []
  const deleted = []
  const cancelled = []
  const messages = []
  const actions = createAdminActions({
    store: {
      cancelWork: id => { cancelled.push(id) },
      appendMessage: (id, message) => { messages.push(message) },
      readRoom: () => room,
      readMessages,
      readWorkRounds,
    },
    attachments,
    workspace,
    readMessages,
    readWorkRounds,
    engine: { patchMemberBot, health },
    live: {
      isAttached: () => false,
      detach: () => {},
      cancel: async () => ({}),
      retireRoomBots,
    },
    emit: () => {},
    roomFiles: { roomDir: () => '' },
    files: { remove: () => {} },
    memberAdd: {},
    memberRemove: {},
    stopRound: async ({ room: target }) => {
      stopped.push(target.id)
      room = { ...room, state: 'stopped', activeRoundId: null, workRound: { status: 'stopped' } }
      return { ok: true }
    },
    readRoom: () => room,
    updateRoom: updateRoom ?? ((id, mutate) => {
      const next = structuredClone(room)
      const change = mutate(next)
      if (change === null || change === undefined || change === false) return null
      room = next
      return room
    }),
    deleteRoom: id => {
      deleted.push(id)
      return true
    },
  })
  return { actions, room: () => room, stopped, deleted, cancelled, messages, patches }
}

test('deleting a room removes the attachments its messages referenced', async () => {
  const deleted = []
  const ctx = setup({
    state: 'idle',
    live: false,
    archivedAt: 1,
    goal: '<attached-image path="/data/attachments/11111111-1111-4111-8111-111111111111.png" name="a.png" />\n看看这个',
  }, {
    readWorkRounds: () => [
      { goal: '<attached-file path="/data/attachments/22222222-2222-4222-8222-222222222222.pdf" name="b.pdf" />' },
    ],
    attachments: { deleteAttachment: async name => { deleted.push(name) } },
  })
  const result = await ctx.actions.delete({ room: ctx.room() })
  assert.equal(result.ok, true)
  assert.deepEqual(deleted.sort(), [
    '11111111-1111-4111-8111-111111111111.png',
    '22222222-2222-4222-8222-222222222222.pdf',
  ])
  assert.deepEqual(ctx.deleted, ['room-1'])
})

test('deleting a multi-worker room hands its integration worktree and branch to the provider', async () => {
  const cleaned = []
  const ctx = setup({
    state: 'idle',
    archivedAt: 1,
    sourceRepo: '/repo',
    branch: 'crew/1/integration',
    repoPath: '/root/1/integration',
    workspace: { provider: 'git' },
    worktrees: { worker: '/root/1/worker' },
    branches: { worker: 'crew/1/worker' },
  }, {
    workspace: {
      provider: () => ({
        id: 'git',
        scratchRoot: () => '/root',
        cleanupRoom: payload => cleaned.push(payload),
      }),
      providerById: null,
      remove: () => {},
    },
  })
  const result = await ctx.actions.delete({ room: ctx.room() })
  assert.equal(result.ok, true)
  assert.deepEqual(cleaned[0].workspaces.integration, {
    path: '/root/1/integration',
    branch: 'crew/1/integration',
    kind: 'worktree',
  })
})

test('a missing room fails rename and archive without touching policy state', async () => {
  const ctx = setup({}, { updateRoom: () => null })
  const renamed = await ctx.actions.rename({ room: ctx.room(), readBody: async () => ({ name: '新名字' }) })
  assert.equal(renamed.ok, false)
  assert.equal(renamed.reason, 'not_found')
  const archived = await ctx.actions.archive({ room: ctx.room(), readBody: async () => ({}) })
  assert.equal(archived.ok, false)
  assert.equal(archived.reason, 'not_found')
  assert.deepEqual(ctx.stopped, [])
})

test('deleting a room cleans its provider workspaces and generated source', async () => {
  const cleaned = []
  const removed = []
  const ctx = setup({
    state: 'idle',
    archivedAt: 1,
    sourceRepo: '/root/room-1',
    workspace: { provider: 'plain', sourceGenerated: true },
    worktrees: { worker: '/root/1/worker' },
    branches: {},
  }, {
    workspace: {
      provider: () => ({
        id: 'plain',
        scratchRoot: () => '/root',
        cleanupRoom: payload => cleaned.push(payload),
      }),
      providerById: null,
      remove: path => removed.push(path),
    },
  })
  const result = await ctx.actions.delete({ room: ctx.room() })
  assert.equal(result.ok, true)
  assert.equal(cleaned.length, 1)
  assert.deepEqual(cleaned[0].workspaces.members.worker, { path: '/root/1/worker', kind: 'copy' })
  assert.deepEqual(removed, ['/root/room-1'])
  assert.deepEqual(ctx.deleted, ['room-1'])
})

test('a room policy reaches every member and is saved', async () => {
  const ctx = setup({
    members: [{
      id: 'lead',
      name: '规划师',
      role: 'lead',
      roleKind: 'planner',
      station: '拆解',
      permissions: { read: true },
      body: { ref: 'bot-lead', engine: 'pi', model: 'm', capabilities: { scope: 'exact' }, spec: { prompt: '你是规划师', mcp: [] } },
    }],
  })
  const result = await ctx.actions.permissions({
    room: ctx.room(),
    readBody: async () => ({ policy: { files: 'confirm', network: 'model', external: 'ask' } }),
  })
  assert.equal(result.ok, true)
  assert.deepEqual(ctx.patches.map(item => item.ref), ['bot-lead'])
  assert.equal(ctx.patches[0].input.lease.approval, 'ask')
  assert.equal(ctx.patches[0].input.lease.network, 'model')
  assert.equal(ctx.room().policy.network, 'model')
  assert.equal(ctx.room().members[0].approval, 'ask')
  assert.match(ctx.messages.at(-1).text, /权限调好了/)
})

test('model-only is refused when the base cannot enforce it', async () => {
  const ctx = setup({
    members: [{
      id: 'lead',
      name: '规划师',
      role: 'lead',
      roleKind: 'planner',
      station: '拆解',
      permissions: { read: true },
      body: { ref: 'bot-lead', engine: 'pi', model: 'm', capabilities: { scope: 'exact' }, spec: { prompt: '你是规划师', mcp: [] } },
    }],
  }, { health: async () => ({ ok: true, networkModes: ['proxy', 'none'] }) })
  const result = await ctx.actions.permissions({
    room: ctx.room(),
    readBody: async () => ({ policy: { network: 'model' } }),
  })
  assert.equal(result.ok, false)
  assert.match(result.error, /还不支持/)
  assert.deepEqual(ctx.patches, [])
  assert.equal(ctx.room().policy, undefined)
})

const memberOf = engine => ({
  id: 'lead',
  name: '规划师',
  role: 'lead',
  roleKind: 'planner',
  station: '拆解',
  permissions: { read: true },
  body: {
    ref: 'bot-lead',
    engine,
    model: 'm',
    // 基座声明的工具面粒度：pi exact，其余 coarse。
    capabilities: { scope: engine === 'pi' ? 'exact' : 'coarse' },
    spec: { prompt: '你是规划师', mcp: [] },
  },
})

test('an engine that cannot scope tools keeps asking even when the room says direct', async () => {
  const claude = setup({ members: [memberOf('claude')] })
  const first = await claude.actions.permissions({
    room: claude.room(),
    readBody: async () => ({ policy: { files: 'direct', network: 'proxy', external: 'auto' } }),
  })
  assert.equal(first.ok, true)
  assert.equal(claude.patches[0].input.lease.approval, 'ask')
  assert.equal(claude.room().members[0].approval, 'ask')

  const pi = setup({ members: [memberOf('pi')] })
  const second = await pi.actions.permissions({
    room: pi.room(),
    readBody: async () => ({ policy: { files: 'direct', network: 'proxy', external: 'auto' } }),
  })
  assert.equal(second.ok, true)
  assert.equal(pi.patches[0].input.lease.approval, 'auto')
})

test('model-only is refused when a member engine cannot scope the network', async () => {
  const ctx = setup({ members: [memberOf('claude')] })
  const result = await ctx.actions.permissions({
    room: ctx.room(),
    readBody: async () => ({ policy: { network: 'model' } }),
  })
  assert.equal(result.ok, false)
  assert.match(result.error, /不支持/)
  assert.deepEqual(ctx.patches, [])
})

test('a member that cannot be patched leaves the old policy in place', async () => {
  const ctx = setup({
    members: [{
      id: 'lead',
      name: '规划师',
      role: 'lead',
      roleKind: 'planner',
      station: '拆解',
      permissions: { read: true },
      body: { ref: 'bot-lead', engine: 'pi', model: 'm', capabilities: { scope: 'exact' }, spec: { prompt: '你是规划师', mcp: [] } },
    }],
  }, { patchMemberBot: async () => { throw new Error('基座没应答') } })
  const result = await ctx.actions.permissions({
    room: ctx.room(),
    readBody: async () => ({ policy: { external: 'ask' } }),
  })
  assert.equal(result.ok, false)
  assert.match(result.error, /有成员没更新/)
  assert.equal(ctx.room().policy, undefined)
})

test('a partial patch rolls the patched members back', async () => {
  const members = [
    { ...memberOf('pi'), id: 'a', name: '甲', body: { ref: 'bot-a', engine: 'pi', model: 'm', capabilities: { scope: 'exact' }, spec: { prompt: 'a', mcp: [] } } },
    { ...memberOf('pi'), id: 'b', name: '乙', body: { ref: 'bot-b', engine: 'pi', model: 'm', capabilities: { scope: 'exact' }, spec: { prompt: 'b', mcp: [] } } },
  ]
  const seen = []
  const ctx = setup({
    members,
    policy: { files: 'direct', network: 'proxy', external: 'ask' },
  }, {
    patchMemberBot: async (ref, input) => {
      seen.push({ ref, approval: input.lease?.approval })
      if (ref === 'bot-b' && input.lease?.approval === 'auto') throw new Error('基座没应答')
    },
  })
  const result = await ctx.actions.permissions({
    room: ctx.room(),
    readBody: async () => ({ policy: { files: 'direct', network: 'proxy', external: 'auto' } }),
  })
  assert.equal(result.ok, false)
  // 甲先落到 auto，乙失败后把甲退回原来的 ask；房间策略保持不变。
  assert.deepEqual(seen, [
    { ref: 'bot-a', approval: 'auto' },
    { ref: 'bot-b', approval: 'auto' },
    { ref: 'bot-a', approval: 'ask' },
  ])
  assert.equal(ctx.room().policy.external, 'ask')
})

test('a running room cannot be archived', async () => {
  const ctx = setup({ workRound: { status: 'active' } })
  const stale = { id: 'room-1', state: 'active', live: false, activeRoundId: null, workRound: { status: 'stopped' } }
  const result = await ctx.actions.archive({ room: stale, readBody: async () => ({}) })
  assert.equal(result.ok, false)
  assert.match(result.error, /正在跑/)
  assert.equal(ctx.room().archivedAt, null)
  assert.deepEqual(ctx.stopped, [])
})

test('a paused room can be archived', async () => {
  const ctx = setup({ state: 'paused', workRound: { status: 'active' } })
  const result = await ctx.actions.archive({ room: ctx.room(), readBody: async () => ({}) })
  assert.equal(result.ok, true)
  assert.deepEqual(ctx.stopped, ['room-1'])
  assert.equal(ctx.room().workRound.status, 'stopped')
  assert.equal(typeof ctx.room().archivedAt, 'number')
})

test('an idle room with a leftover open round is stopped before archive', async () => {
  const ctx = setup({ state: 'idle', activeRoundId: 'round-9', workRound: { status: 'active' } })
  const result = await ctx.actions.archive({ room: ctx.room(), readBody: async () => ({}) })
  assert.equal(result.ok, true)
  assert.deepEqual(ctx.stopped, ['room-1'])
  assert.equal(ctx.room().workRound.status, 'stopped')
  assert.equal(typeof ctx.room().archivedAt, 'number')
})

test('archiving clears a leftover round pointer without stopping again', async () => {
  const ctx = setup({ activeRoundId: 'round-9', workRound: { status: 'completed' } })
  await ctx.actions.archive({ room: ctx.room(), readBody: async () => ({}) })
  assert.deepEqual(ctx.stopped, [])
  assert.equal(ctx.room().activeRoundId, null)
  assert.equal(typeof ctx.room().archivedAt, 'number')
})

test('a room stays when the base could not retire its bots', async () => {
  const ctx = setup({ archivedAt: 1 }, { retireRoomBots: async () => { throw new Error('base 500 /api/bots/x: boom') } })
  const result = await ctx.actions.delete({ room: ctx.room() })
  assert.equal(result.ok, false)
  assert.match(result.error, /基座没能清理这个房间的成员/)
  assert.deepEqual(ctx.deleted, [])
})

test('an archived room can be deleted even with a leftover round pointer', async () => {
  const ctx = setup({ archivedAt: 1, state: 'stopped', activeRoundId: 'round-9', workRound: { status: 'active' } })
  const result = await ctx.actions.delete({ room: ctx.room() })
  assert.equal(result.ok, true)
  assert.deepEqual(ctx.deleted, ['room-1'])
})

test('a studio with an open round still cannot be deleted before stopping', async () => {
  const ctx = setup({ state: 'active', activeRoundId: 'round-1', workRound: { status: 'active' } })
  const result = await ctx.actions.delete({ room: ctx.room() })
  assert.equal(result.ok, false)
  assert.deepEqual(ctx.deleted, [])
})

test('an unarchived chat room cannot be deleted', async () => {
  const ctx = setup({
    roomType: 'chat',
    state: 'active',
    activeRoundId: 'round-1',
    workRound: { status: 'active' },
    chat: { phase: 'concluded', running: false, hostThinking: false },
  })
  const result = await ctx.actions.delete({ room: ctx.room() })
  assert.equal(result.ok, false)
  assert.match(result.error, /还没有归档/)
  assert.deepEqual(ctx.deleted, [])
})

test('a chat round that is still running cannot be deleted', async () => {
  const ctx = setup({ roomType: 'chat', state: 'active', chat: { phase: 'discussing', running: true } })
  const result = await ctx.actions.delete({ room: ctx.room() })
  assert.equal(result.ok, false)
  assert.deepEqual(ctx.deleted, [])
})

test('archiving stops an active promise and cancels its tick', async () => {
  const ctx = setup({
    promise: { text: '每周挑 5 个项目', status: 'active', nextAt: 123, version: 1 },
  })
  await ctx.actions.archive({ room: ctx.room(), readBody: async () => ({}) })
  assert.equal(ctx.room().promise.status, 'stopped')
  assert.equal(ctx.room().promise.stoppedReason, 'archived')
  assert.deepEqual(ctx.cancelled, ['promise.tick:room-1:123:1'])
})

test('unarchiving leaves the promise stopped', async () => {
  const ctx = setup({
    archivedAt: 1,
    promise: { text: '每周挑 5 个项目', status: 'stopped', nextAt: 123, version: 1, stoppedReason: 'archived' },
  })
  await ctx.actions.archive({ room: ctx.room(), readBody: async () => ({ archived: false }) })
  assert.equal(ctx.room().archivedAt, null)
  assert.equal(ctx.room().live, true)
  assert.equal(ctx.room().promise.status, 'stopped')
  assert.equal(ctx.cancelled.length, 0)
})

test('deleting a room cancels its promise tick', async () => {
  const ctx = setup({
    state: 'stopped',
    archivedAt: 1,
    promise: { text: '每周挑 5 个项目', status: 'stopped', nextAt: 123, version: 1 },
  })
  await ctx.actions.delete({ room: ctx.room() })
  assert.deepEqual(ctx.cancelled, ['promise.tick:room-1:123:1'])
})
