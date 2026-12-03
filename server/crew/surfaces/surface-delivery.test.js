import assert from 'node:assert/strict'
import test from 'node:test'
import { createBaseSurface } from './base.js'
import { createEchoSurface } from './echo.js'
import { createSurfaceRegistry } from '../surface-port.js'
import { deliverToMember } from '../surface-delivery.js'

const room = (body = { kind: 'echo' }) => ({
  id: 'room-1',
  chatRoom: { id: 'chat-1' },
  members: [
    { id: 'planner', name: '规划师', body: { kind: 'base', ref: 'bot-planner', name: '规划师' } },
    { id: 'worker', name: '执行官', body },
  ],
})

const setup = (current = room()) => {
  const echo = createEchoSurface()
  const engine = {
    sendTurn: async () => {
      throw new Error('echo 成员不应调用基座')
    },
  }
  const store = { readRoom: () => current }
  const surfaces = createSurfaceRegistry({
    surfaces: [createBaseSurface({ engine }), echo],
  })
  return { echo, engine, store, surfaces }
}

test('a member bound to echo gets the same envelope without touching the base', async () => {
  const ctx = setup()
  const result = await deliverToMember({
    engine: ctx.engine,
    store: ctx.store,
    roomId: 'room-1',
    memberId: 'worker',
    surfaces: ctx.surfaces,
    text: '开始这一步',
    sendId: 'echo-0001',
    from: 'planner',
  })

  assert.equal(result.echo, true)
  assert.deepEqual(ctx.echo.deliveries[0], {
    roomId: 'room-1',
    memberId: 'worker',
    text: '[来自 规划师 · 阶段交接 · 按你的角色执行]\n开始这一步',
    sendId: 'echo-0001',
    intent: 'handoff',
    from: 'planner',
  })
})

test('the task environment is the same on a non-base surface', async () => {
  const current = room()
  current.worktrees = { worker: '/work/worker' }
  current.workRound = { inputs: { groups: ['g1'], files: [{ name: 'a.png', path: '/inputs/g1/a.png', mime: 'image/png' }] } }
  current.members = current.members.map(member => member.id === 'worker'
    ? { ...member, permissions: { read: true, write: true, exec: false } }
    : member)
  const ctx = setup(current)
  await deliverToMember({
    engine: ctx.engine,
    store: ctx.store,
    roomId: 'room-1',
    memberId: 'worker',
    surfaces: ctx.surfaces,
    text: '开始这一步',
    sendId: 'echo-env-0001',
  })
  assert.match(ctx.echo.deliveries[0].text, /【任务环境】/)
  assert.match(ctx.echo.deliveries[0].text, /g1\/a\.png/)
  assert.match(ctx.echo.deliveries[0].text, /工具面：read \/ write/)
})

test('a provided task package is what the body receives', async () => {
  const ctx = setup()
  const task = {
    environment: { workspace: 'worker', tools: ['read'] },
    inputs: [{ inputId: 'g9', name: 'z.png', mime: 'image/png', sha256: 'hash-z', index: 0 }],
  }
  await deliverToMember({
    engine: ctx.engine,
    store: ctx.store,
    roomId: 'room-1',
    memberId: 'worker',
    surfaces: ctx.surfaces,
    text: '开始',
    task,
  })
  assert.match(ctx.echo.deliveries[0].text, /g9\/z\.png/)
  assert.match(ctx.echo.deliveries[0].text, /工具面：read/)
})

test('a member with an unknown surface fails closed', async () => {
  const ctx = setup(room({ kind: 'robot' }))
  await assert.rejects(
    () => deliverToMember({
      engine: ctx.engine,
      store: ctx.store,
      roomId: 'room-1',
      memberId: 'worker',
      surfaces: ctx.surfaces,
      text: '开始',
    }),
    /没有 robot 类型的 surface/,
  )
  assert.equal(ctx.echo.deliveries.length, 0)
})

test('the surface port carries hold and cancel as room operations', async () => {
  const ctx = setup()
  const surface = ctx.surfaces.of(room(), 'worker')
  await surface.hold({ roomId: 'chat-1', memberId: 'worker', held: true })
  await surface.cancel({ roomId: 'chat-1', queueId: 'queue-1' })
  assert.deepEqual(ctx.echo.operations.map(item => item.op), ['hold', 'cancel'])
})
