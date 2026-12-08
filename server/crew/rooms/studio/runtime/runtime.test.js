import assert from 'node:assert/strict'
import test from 'node:test'
import { busyBaseDeferral, createStudioRuntime } from './runtime.js'

test('a busy base group defers the effect instead of failing it', () => {
  const retryAt = busyBaseDeferral({
    error: Object.assign(new Error('base 409 /api/groups/x/messages'), { status: 409 }),
    createdAt: 1_000,
    now: 10_000,
  })
  assert.equal(retryAt, 15_000)
  assert.equal(busyBaseDeferral({
    error: new Error('base 409 /api/groups/x/messages: {"error":"这一轮还在跑；先等它结束"}'),
    createdAt: 1_000,
    now: 10_000,
  }), 15_000)
})

test('other errors, and a busy group that never frees up, are real failures', () => {
  assert.equal(busyBaseDeferral({ error: new Error('没有配置命令执行端口'), createdAt: 0, now: 10_000 }), null)
  assert.equal(busyBaseDeferral({
    error: new Error('这一轮还在跑'),
    createdAt: 0,
    now: 31 * 60_000,
  }), null)
})

test('a queued rework without a source is attributed to the person, not the verifier', async () => {
  const room = {
    id: 'room-1',
    roomType: 'studio',
    state: 'active',
    stages: [{ title: 'impl', kind: 'deliverable', state: 'active', deliverable: 'ship it', clauseIds: [] }],
    members: [{ id: 'worker', role: 'worker', roleKind: 'executor', body: { kind: 'base', name: 'Worker' } }],
    workRound: { id: 'round-1', status: 'active' },
    worktrees: { worker: '/tmp/worker' },
  }
  const calls = []
  const store = {
    readRoom: () => room,
    readMessages: () => [],
    appendEvent: () => {},
    completeWork: () => {},
    deferWork: () => {},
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
    roomId: 'room-1',
    turns: {
      startStage: async (_room, index, options) => { calls.push({ index, options }) },
    },
  }
  const handled = await runtime.handleWork(entry, {
    id: 'w-1',
    roomId: 'room-1',
    kind: 'studio.dispatch',
    createdAt: Date.now(),
    leaseToken: 't',
    payload: { stageIndex: 0, rework: true, note: '改一下' },
  })
  assert.equal(handled, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].options.source, 'you')
})
