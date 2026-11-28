// 人说话时成员正忙：基座 409 拒收。这句话不能丢，也不能靠内存定时器等它空出来。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createCrewPorts } from '../../crew-ports.js'
import { createLiveRooms } from '../../rooms/live/live.js'
import { createStore } from '../../store.js'

const setup = async ({ busyTimes = 1 } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'lodge-resend-'))
  const store = createStore({ dataDir: join(dir, 'db') })
  store.writeRoom({
    id: 'room-1',
    kind: 'room',
    roomType: 'chat',
    name: '聊天',
    goal: '聊点事',
    state: 'active',
    live: true,
    repoPath: dir,
    sourceRepo: dir,
    workspace: { provider: 'git', capabilities: {} },
    members: [{
      id: 'host',
      name: '主持',
      role: 'lead',
      roleKind: 'planner',
      permissions: { read: true },
      body: { kind: 'base', ref: 'bot-host', name: 'Host1', roomRef: 'chat-1', sessionRef: 'thread-1' },
    }],
    chatRoom: { id: 'chat-1', sessionRef: 'thread-1' },
    chat: { round: 1, phase: 'discussing', running: false },
    usage: { turns: 0, costMicroUsd: 0 },
  })
  const sent = []
  let busy = busyTimes
  const engine = {
    capabilities: () => ({ approvals: true, streaming: true, provisioning: true, mentions: true }),
    rooms: async () => [{
      id: 'chat-1',
      name: '聊天',
      sessionRef: 'thread-1',
      working: false,
      usage: { turns: 0, costMicroUsd: 0, tokens: {} },
    }],
    history: async () => ({ messages: [] }),
    subscribe: () => () => {},
    sendTurn: async input => {
      sent.push(input)
      if (busy > 0) {
        busy -= 1
        throw Object.assign(new Error('base 409 /api/groups/chat-1/messages: busy'), { status: 409 })
      }
      return { accepted: true, messageId: 'm-1' }
    },
  }
  const live = createLiveRooms({ store, engine, emit: () => {}, ports: createCrewPorts() })
  await live.attach(store.readRoom('room-1'))
  return { dir, store, live, sent, room: () => store.readRoom('room-1'), close: () => rmSync(dir, { recursive: true, force: true }) }
}

const workOf = store => store.readWork('room-1')

test('a refused send waits in the room, then goes out when the member is free', async () => {
  const ctx = await setup({ busyTimes: 2 })
  try {
    const sent = await ctx.live.send('room-1', '等你说完再说')
    assert.equal(sent.pending, true)
    const waiting = ctx.store.readMessage('room-1', `optimistic:${sent.sendId}`)
    assert.equal(waiting.meta.pending, true)
    assert.match(waiting.meta.pendingSend.text, /等你说完再说/)
    assert.equal(workOf(ctx.store).length, 1)
    assert.equal(workOf(ctx.store)[0].kind, 'chat.resend')

    // 成员还在跑：这一拍不算失败，只把到点时间推后。
    const first = ctx.store.claimWork('room-1', { now: Date.now() + 60_000 })
    await assert.rejects(() => ctx.live.handleWork(first), error => error?.deferred === true)
    const pending = workOf(ctx.store)[0]
    assert.equal(pending.status, 'pending')
    assert.equal(pending.attempts, 1, '等待不计入尝试次数')

    // 成员空出来了：同一条话原样发出去，待发标记收掉。
    const second = ctx.store.claimWork('room-1', { now: Date.now() + 120_000 })
    assert.equal(await ctx.live.handleWork(second), true)
    assert.equal(ctx.store.readMessage('room-1', `optimistic:${sent.sendId}`).meta.pending, undefined)
    assert.equal(ctx.sent.at(-1).sendId, sent.sendId, '重投还是同一个 sendId，基座回显才能对上')
    assert.match(ctx.sent.at(-1).text, /等你说完再说/)
  } finally {
    ctx.close()
  }
})

test('a send nobody can take is shown as failed instead of waiting forever', async () => {
  const ctx = await setup({ busyTimes: 1 })
  try {
    const sent = await ctx.live.send('room-1', '等你')
    const event = ctx.store.claimWork('room-1', { now: Date.now() + 60_000 })
    const threeHoursLater = { ...event, createdAt: Date.now() - 3 * 60 * 60 * 1000 }
    assert.equal(await ctx.live.handleWork(threeHoursLater), true)
    const message = ctx.store.readMessage('room-1', `optimistic:${sent.sendId}`)
    assert.equal(message.meta.pending, false)
    assert.equal(message.meta.sendFailed, true)
    const notice = ctx.store.readMessages('room-1').find(item => item.kind === 'system' && /一直没有发出去/.test(item.text))
    assert.ok(notice, '要留一句人看得懂的话')
  } finally {
    ctx.close()
  }
})


const memberSetup = async ({ busyTimes = 1 } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'lodge-member-resend-'))
  const store = createStore({ dataDir: join(dir, 'db') })
  store.writeRoom({
    id: 'room-2',
    kind: 'room',
    roomType: 'chat',
    name: '问一句',
    goal: '接着干',
    state: 'active',
    live: true,
    repoPath: dir,
    sourceRepo: dir,
    workspace: { provider: 'git', capabilities: {} },
    members: [{
      id: 'planner',
      name: '规划师',
      role: 'lead',
      roleKind: 'planner',
      body: { kind: 'base', ref: 'bot-planner', name: 'Planner1', roomRef: 'chat-2', sessionRef: 'thread-2' },
    }],
    chatRoom: { id: 'chat-2', sessionRef: 'thread-2' },
    chat: { round: 1, phase: 'discussing', running: false },
    usage: { turns: 0, costMicroUsd: 0 },
  })
  const sent = []
  let busy = busyTimes
  const engine = {
    capabilities: () => ({ approvals: true, streaming: true, provisioning: true, mentions: true }),
    rooms: async () => [{
      id: 'chat-2',
      name: '问一句',
      sessionRef: 'thread-2',
      working: false,
      usage: { turns: 0, costMicroUsd: 0, tokens: {} },
    }],
    history: async () => ({ messages: [] }),
    subscribe: () => () => {},
    sendTurn: async input => {
      sent.push(input)
      if (busy > 0) {
        busy -= 1
        throw Object.assign(new Error('base 409 /api/groups/chat-2/messages: busy'), { status: 409 })
      }
      return { accepted: true, messageId: 'm-9' }
    },
  }
  const live = createLiveRooms({ store, engine, emit: () => {}, ports: createCrewPorts() })
  await live.attach(store.readRoom('room-2'))
  return { store, live, sent, close: () => rmSync(dir, { recursive: true, force: true }) }
}

test('a human word to a busy member waits the same way, not a raw 409', async () => {
  const ctx = await memberSetup({ busyTimes: 1 })
  try {
    const sent = await ctx.live.sendToMember('room-2', 'planner', '继续', { from: 'you', intent: 'message' })
    assert.equal(sent.pending, true)
    const waiting = ctx.store.readMessage('room-2', `optimistic:${sent.sendId}`)
    assert.equal(waiting.meta.pending, true)
    assert.equal(waiting.meta.pendingSend.memberId, 'planner')
    assert.equal(ctx.store.readWork('room-2')[0].kind, 'member.resend')

    // 成员空出来：同一句话原样投给同一位成员，待发标记收掉。
    const next = ctx.store.claimWork('room-2', { now: Date.now() + 60_000 })
    assert.equal(await ctx.live.handleWork(next), true)
    assert.equal(ctx.store.readMessage('room-2', `optimistic:${sent.sendId}`).meta.pending, undefined)
    assert.equal(ctx.sent.at(-1).sendId, sent.sendId)
    assert.match(ctx.sent.at(-1).text, /继续/)
  } finally {
    ctx.close()
  }
})

test('a platform notice keeps its own error instead of becoming a queued human word', async () => {
  const ctx = await memberSetup({ busyTimes: 1 })
  try {
    await assert.rejects(
      () => ctx.live.sendToMember('room-2', 'planner', '排一下', { from: '系统', intent: 'align' }),
      error => error?.status === 409,
    )
    assert.equal(ctx.store.readWork('room-2').length, 0)
  } finally {
    ctx.close()
  }
})
