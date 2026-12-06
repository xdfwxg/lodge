import assert from 'node:assert/strict'
import test from 'node:test'
import { createHandoff } from './handoff.js'
import { closeAssignment } from '../../../assignments.js'
import { withAssignments } from '../../../testing/room.js'
import { taskContentHashOf } from '../../../task-package.js'

const room = (over = {}) => ({
  id: 'room-1',
  roomType: 'studio',
  goal: '把 hello 改成 greet',
  members: [
      { "id": "worker", "name": "执行官", body: {"kind":"base","name":"WorkerBase"} },
      { "id": "verifier", "name": "验收员", body: {"kind":"base","name":"VerifierBase"} },
    ],
  stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
  plan: { done: ['测试通过'] },
  constraints: ['不改测试'],
  ...over,
})

const setup = (initial = room(), deliver = null) => {
  let current = initial
  const messages = []
  const events = []
  let seq = 0
  const store = withAssignments({
    readRoom: () => current,
    readMessage: (roomId, id) => messages.find(item => item.id === id) ?? null,
    readMessages: () => messages,
    appendMessage: (roomId, message) => {
      const stored = { ...message, id: `m-${++seq}`, roomId, seq, ts: 1 }
      messages.push(stored)
      return stored
    },
    upsertMessage: message => {
      const index = messages.findIndex(item => item.id === message.id)
      if (index >= 0) messages[index] = message
      return message
    },
    updateRoom: (roomId, mutate) => {
      mutate(current)
      return current
    },
    appendEvent: (roomId, type, payload) => events.push({ roomId, type, payload }),
  })
  const sent = []
  const handoff = createHandoff({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: deliver ?? (async (memberId, text, options = {}) => {
      sent.push({ memberId, text, options })
      return { messageId: null }
    }),
  })
  return { handoff, store, messages, events, sent, room: () => current }
}

test('a handoff writes an assignment, wakes the member and writes no room message', async () => {
  const ctx = setup()
  const sent = await ctx.handoff.trigger({
    room: ctx.room(),
    stage: ctx.room().stages[0],
    index: 0,
    from: 'lead',
    to: 'worker',
    reason: 'dispatch',
    prompt: '阶段 1「实现」已确认。验收命令：npm test。',
  })
  assert.equal(typeof sent.sentAt, 'number')
  assert.equal(sent.reason, 'dispatch')
  assert.equal(ctx.sent.length, 1)
  assert.equal(ctx.sent[0].memberId, 'worker')
  assert.equal(ctx.sent[0].text, '阶段 1「实现」已确认。验收命令：npm test。')
  assert.equal(ctx.sent[0].options.intent, 'handoff')
  assert.equal(ctx.sent[0].options.from, 'lead')
  assert.equal(ctx.sent[0].options.sendId, sent.id)
  assert.match(ctx.sent[0].options.sendId, /^a-[a-f0-9]{32}$/)
  assert.equal(ctx.messages.length, 0)
  assert.equal(ctx.store.readAssignment(sent.id).brief.done[0], '测试通过')
  assert.deepEqual(ctx.events.map(event => event.type), ['assignment.created', 'assignment.sent'])
})

test('a sent handoff is not woken again', async () => {
  const ctx = setup()
  const params = {
    room: ctx.room(),
    stage: ctx.room().stages[0],
    index: 0,
    from: 'lead',
    to: 'worker',
    reason: 'dispatch',
    prompt: '阶段 1「实现」已确认。',
  }
  await ctx.handoff.trigger(params)
  await ctx.handoff.trigger(params)
  assert.equal(ctx.sent.length, 1)
  assert.equal(ctx.store.readAssignments('room-1').length, 1)
})

test('a transport failure marks the handoff failed without changing the stage', async () => {
  const ctx = setup(room(), async () => {
    throw new Error('执行官 还没有连上 Lodge 服务，消息没有送出')
  })
  await assert.rejects(
    () => ctx.handoff.trigger({
      room: ctx.room(),
      stage: ctx.room().stages[0],
      index: 0,
      from: 'lead',
      to: 'worker',
      reason: 'dispatch',
      prompt: '阶段开始',
    }),
    /还没有连上 Lodge 服务/,
  )
  assert.equal(typeof ctx.store.readAssignments('room-1')[0].deliveryFailedAt, 'number')
  assert.equal(ctx.room().stages[0].state, 'active')
  assert.deepEqual(ctx.events.map(event => event.type), ['assignment.created', 'assignment.delivery_failed'])
})

test('a gate-context failure is a delivery failure, not a closed work assignment', async () => {
  const ctx = setup()
  const params = {
    room: ctx.room(),
    stage: ctx.room().stages[0],
    index: 0,
    from: 'lead',
    to: 'worker',
    reason: 'dispatch',
    prompt: '阶段 1「实现」已确认。',
  }
  await assert.rejects(
    () => ctx.handoff.trigger({
      ...params,
      beforeSend: () => { throw new Error('gate context 写不进去：没有工作文件夹') },
    }),
    /没有工作文件夹/,
  )
  const failed = ctx.store.readAssignments('room-1')[0]
  assert.equal(typeof failed.deliveryFailedAt, 'number')
  assert.equal(failed.closedAt, null)
  assert.equal(ctx.sent.length, 0)
  const sent = await ctx.handoff.trigger({ ...params, beforeSend: async () => {} })
  assert.equal(sent.id, failed.id)
  assert.equal(ctx.sent.length, 1)
})

test('a retry after a transport failure reopens the same assignment', async () => {
  let attempts = 0
  const ctx = setup(room(), async () => {
    attempts += 1
    if (attempts === 1) throw new Error('暂时送不到')
    return { messageId: null }
  })
  const params = {
    room: ctx.room(),
    stage: ctx.room().stages[0],
    index: 0,
    from: 'lead',
    to: 'worker',
    reason: 'dispatch',
    prompt: '阶段 1「实现」已确认。',
  }
  await assert.rejects(() => ctx.handoff.trigger(params), /暂时送不到/)
  const failed = ctx.store.readAssignments('room-1')[0]
  assert.equal(typeof failed.deliveryFailedAt, 'number')
  const sent = await ctx.handoff.trigger({ ...params, prompt: '重试时的新提示' })
  const rows = ctx.store.readAssignments('room-1')
  assert.equal(rows.length, 1)
  assert.equal(sent.id, failed.id)
  assert.equal(sent.parentAssignmentId, null)
  assert.equal(typeof sent.sentAt, 'number')
  // 送达失败是历史事实，重发成功不抹掉它；closedAt 仍然没有。
  assert.equal(ctx.store.readAssignment(failed.id).deliveryFailedAt, failed.deliveryFailedAt)
  assert.equal(ctx.store.readAssignment(failed.id).closedAt, null)
  assert.equal(ctx.store.readAssignment(failed.id).brief.prompt, '重试时的新提示')
  assert.deepEqual(ctx.events.map(event => event.type), [
    'assignment.created', 'assignment.delivery_failed', 'assignment.sent',
  ])
  assert.equal(ctx.store.readMessages().length, 0)
})

test('a rework retry with a new parent stays the same handoff', async () => {
  // 真房：每次重试都把上一次失败的 assignment 当 parent，身份跟着变，6 秒一条新交接。
  // 有 beat 时身份只认这一拍，parent 变化不能生成新交接。
  let attempts = 0
  const ctx = setup(room(), async () => {
    attempts += 1
    if (attempts === 1) throw new Error('暂时送不到')
    return { messageId: null }
  })
  const params = {
    room: ctx.room(),
    stage: ctx.room().stages[0],
    index: 0,
    from: 'lead',
    to: 'worker',
    reason: 'rework',
    prompt: '按验收意见重做。',
    rework: true,
    beat: { message: 'm-rework-1' },
    parentAssignmentId: 'a-old-1',
  }
  await assert.rejects(() => ctx.handoff.trigger(params), /暂时送不到/)
  const failed = ctx.store.readAssignments('room-1')[0]
  const sent = await ctx.handoff.trigger({
    ...params,
    parentAssignmentId: 'a-old-2',
    prompt: '重试时的新提示',
  })
  const rows = ctx.store.readAssignments('room-1')
  assert.equal(rows.length, 1)
  assert.equal(sent.id, failed.id)
  assert.equal(sent.parentAssignmentId, 'a-old-1')
  assert.equal(typeof sent.sentAt, 'number')
})

test('a work failure re-dispatches as a new beat, not a delivery retry', async () => {
  const ctx = setup()
  const params = {
    room: ctx.room(),
    stage: ctx.room().stages[0],
    index: 0,
    from: 'lead',
    to: 'worker',
    reason: 'dispatch',
    prompt: '阶段 1「实现」已确认。',
  }
  const first = await ctx.handoff.trigger(params)
  closeAssignment(ctx.store, first.id, 'failed')
  const second = await ctx.handoff.trigger(params)
  const rows = ctx.store.readAssignments('room-1')
  assert.equal(rows.length, 2)
  assert.notEqual(second.id, first.id)
  assert.equal(second.parentAssignmentId, first.id)
  assert.equal(second.deliveryFailedAt, null)
})

test('a delivered assignment is not woken twice', async () => {
  const ctx = setup()
  const params = {
    room: ctx.room(),
    stage: ctx.room().stages[0],
    index: 0,
    from: 'lead',
    to: 'worker',
    reason: 'dispatch',
    prompt: '阶段 1「实现」已确认。',
  }
  const first = await ctx.handoff.trigger(params)
  ctx.store.updateAssignment(first.id, assignment => {
    assignment.submittedAt = 1
    return true
  })
  const second = await ctx.handoff.trigger(params)
  assert.equal(typeof second.submittedAt, 'number')
  assert.equal(ctx.sent.length, 1)
  assert.equal(ctx.messages.length, 0)
})

test('a second rework beat reaches the executor even after the first one reported', async () => {
  const ctx = setup()
  const params = {
    room: ctx.room(),
    stage: ctx.room().stages[0],
    index: 0,
    from: 'lead',
    to: 'worker',
    reason: 'rework',
    prompt: '按验收意见重做。',
    rework: true,
    beat: { message: 'm-rework-1' },
  }
  const first = await ctx.handoff.trigger(params)
  ctx.store.updateAssignment(first.id, assignment => {
    assignment.submittedAt = 1
    return true
  })
  const second = await ctx.handoff.trigger({ ...params, beat: { message: 'm-rework-2' } })
  assert.equal(ctx.sent.length, 2)
  assert.notEqual(second.id, first.id)
  assert.equal(ctx.store.readAssignments('room-1').length, 2)
})

test('replaying the same rework beat stays idempotent', async () => {
  const ctx = setup()
  const params = {
    room: ctx.room(),
    stage: ctx.room().stages[0],
    index: 0,
    from: 'lead',
    to: 'worker',
    reason: 'rework',
    prompt: '按验收意见重做。',
    rework: true,
    beat: { message: 'm-rework-1' },
  }
  const first = await ctx.handoff.trigger(params)
  const again = await ctx.handoff.trigger(params)
  assert.equal(ctx.sent.length, 1)
  assert.equal(again.id, first.id)
})


test('a fresh beat always reaches the member, even with the same prompt', async () => {
  // 「再问一次」本身就是新的一拍：内容一模一样也不能被上一次去重吞掉（真房：第二次没发出去）。
  const ctx = setup()
  const params = {
    room: ctx.room(),
    stage: ctx.room().stages[0],
    index: 0,
    from: 'lead',
    to: 'worker',
    reason: 'decision',
    prompt: '这份交付和例子对不上，请判断改实现还是改例子。',
    beat: { fresh: true },
  }
  const first = await ctx.handoff.trigger(params)
  const second = await ctx.handoff.trigger(params)
  assert.equal(ctx.sent.length, 2)
  assert.notEqual(second.id, first.id)
})

test('a handoff carries the dispatch task package to the body', async () => {
  const ctx = setup()
  const task = { identity: { roomId: 'room-1' }, inputs: [] }
  await ctx.handoff.trigger({
    room: ctx.room(),
    stage: ctx.room().stages[0],
    index: 0,
    from: 'lead',
    to: 'worker',
    reason: 'dispatch',
    prompt: '开始。',
    task,
  })
  assert.equal(ctx.sent[0].options.task, task)
  assert.equal(task.identity.assignmentId, ctx.sent[0].options.sendId)
})

test('a dispatch records one task.package and the assignment only references it', async () => {
  const ctx = setup()
  const content = { schemaVersion: 1, roomId: 'room-1', goal: '把 hello 改成 greet' }
  const task = {
    identity: { roomId: 'room-1' },
    inputs: [],
    packageSchemaVersion: 1,
    workPackage: { title: '把 hello 改成 greet', files: ['hello.txt'], clauseIds: ['c1'] },
    taskContent: content,
    taskContentHash: taskContentHashOf(content),
  }
  const sent = await ctx.handoff.trigger({
    room: ctx.room(),
    stage: ctx.room().stages[0],
    index: 0,
    from: 'lead',
    to: 'worker',
    reason: 'dispatch',
    prompt: '开始。',
    task,
  })

  const manifest = ctx.events.find(event => event.type === 'task.package')
  assert.equal(manifest.payload.taskContentHash, task.taskContentHash)
  assert.equal(taskContentHashOf(manifest.payload.content), manifest.payload.taskContentHash)
  assert.equal(ctx.events.filter(event => event.type === 'task.package').length, 1)
  const created = ctx.events.find(event => event.type === 'assignment.created')
  assert.equal(created.payload.taskContentHash, task.taskContentHash)
  assert.match(created.payload.assignmentHash, /^sha256:[0-9a-f]{64}$/)
  assert.equal(ctx.store.readAssignment(sent.id).context.taskContentHash, task.taskContentHash)
  assert.equal(ctx.store.readAssignment(sent.id).context.assignmentHash, created.payload.assignmentHash)
})

test('a beat that names no fact is refused instead of silently deduping', async () => {
  // 调用方拼的字符串曾经撞上另一件事的键，交接被悄悄吞掉；认不出的形状当场报错。
  const ctx = setup()
  await assert.rejects(
    ctx.handoff.trigger({
      room: ctx.room(),
      stage: ctx.room().stages[0],
      index: 0,
      from: 'lead',
      to: 'worker',
      reason: 'rework',
      prompt: '重做。',
      beat: { nonce: 'rework-1' },
    }),
    /beat/,
  )
  assert.equal(ctx.sent.length, 0)
})
