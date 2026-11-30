import assert from 'node:assert/strict'
import test from 'node:test'
import { createServiceStages } from './service-stages.js'
import { withAssignments } from '../../../testing/room.js'

const room = (over = {}) => ({
  id: 'room-1',
  kind: 'room',
  state: 'active',
  live: true,
  demo: false,
  busy: false,
  openQuestion: null,
  verifiers: [],
  workers: ['worker'],
  usage: { costMicroUsd: 0, budgetMicroUsd: 0 },
  stages: [
    { title: '实现', kind: 'deliverable', state: 'active', deliverable: 'ship it', tasks: [] },
    { title: '验收与结论', kind: 'decision', state: 'pending' },
  ],
  members: [
      { id: 'worker', name: '执行者', role: 'worker', roleKind: 'executor', body: { kind: 'base', name: '执行者' } },
    ],
  ...over,
})

const setup = initial => {
  let current = initial
  const messages = []
  const store = withAssignments({
    readRooms: () => [current],
    readMessages: () => messages,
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
  })
  const calls = []
  const stages = createServiceStages({
    store,
    live: {
      reworkStage: async (target, index, note) => { calls.push({ target, index, note }) },
      isAttached: () => true,
      resume: async (id, options) => { calls.push({ resume: id, options }) },
      startStage: async (value, index) => { calls.push({ startStage: index }) },
    },
    emit: () => {},
    completeRoom: value => value,
    roomFiles: { writeGoal: () => {} },
  })
  return { store, stages, room: () => current, messages, calls }
}

test('rework records the human objection and re-dispatches the active stage', async () => {
  const ctx = setup(room())
  ctx.store.writeAssignment({
    id: 'as-work', roomId: 'room-1', stageIndex: 0, toMemberId: 'worker', reason: 'dispatch',
    brief: {}, status: 'reported', context: {}, flags: {},
  })
  const result = await ctx.stages.rework(ctx.room(), { stage: 0, note: '方向不对' })
  assert.equal(result.ok, true)
  const rework = [...ctx.messages].reverse().find(message => message.kind === 'rework')
  assert.equal(rework.text, '方向不对')
  const context = [...ctx.messages].reverse().find(message => message.kind === 'human-context')
  assert.equal(context.text, '方向不对')
  assert.equal(context.meta.source, 'rework')
  assert.equal(context.meta.stage, 0)
  assert.equal(ctx.calls.length, 1)
  assert.equal(ctx.calls[0].index, 0)
  assert.equal(ctx.calls[0].note, '方向不对')
  assert.equal(ctx.store.readAssignment('as-work').status, 'failed')
  assert.equal(ctx.room().lastPlannerDecision ?? null, null)
})

test('a planner tool can rewind while its own turn is busy', () => {
  const ctx = setup(room({ busyMembers: ['planner'] }))
  const blocked = ctx.stages.rewind(ctx.room(), { stage: 0, note: '补一句：先看 README' })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.reason, 'conflict')
  const allowed = ctx.stages.rewind(ctx.room(), { stage: 0, note: '补一句：先看 README' }, { allowBusy: true })
  assert.equal(allowed.ok, true)
  assert.equal(ctx.room().stages[0].state, 'active')
})

test('rewinding to an earlier step reopens it and resets everything after it', async () => {
  const ctx = setup(room({
    stageBases: { 0: 'base-0', 1: 'base-1', 2: 'base-2' },
    stages: [
      { title: '实现', kind: 'deliverable', state: 'passed', deliverable: 'ship it' },
      { title: '补一条', kind: 'deliverable', state: 'active', deliverable: 'ship it' },
      { title: '验收与结论', kind: 'decision', state: 'pending' },
    ],
  }))
  ctx.store.writeAssignment({
    id: 'as-old', roomId: 'room-1', stageIndex: 0, toMemberId: 'worker', reason: 'dispatch',
    brief: {}, status: 'sent', context: {}, flags: {},
  })
  ctx.store.writeAssignment({
    id: 'as-next', roomId: 'room-1', stageIndex: 1, toMemberId: 'worker', reason: 'dispatch',
    brief: {}, status: 'sent', context: {}, flags: {},
  })
  const result = await ctx.stages.rewind(ctx.room(), { stage: 0, note: '目标理解错了，回到第一步' })
  assert.equal(result.ok, true)
  assert.deepEqual(ctx.room().stages.map(stage => stage.state), ['active', 'pending', 'pending'])
  assert.deepEqual(ctx.room().stageBases, { 0: 'base-0' })
  assert.equal(ctx.store.readAssignment('as-old').status, 'failed')
  assert.equal(ctx.store.readAssignment('as-next').status, 'cancelled')
  const markers = ctx.messages.filter(message => message.kind === 'rework')
  assert.deepEqual(markers.map(message => message.meta.stage), [0, 1, 2])
  assert.equal(markers[0].text, '目标理解错了，回到第一步')
  assert.equal(markers[0].meta.source, 'rewind')
  assert.equal(markers[1].meta.source, 'rewind')
  assert.equal(ctx.calls.length, 1)
  assert.equal(ctx.calls[0].index, 0)
  assert.equal(ctx.calls[0].note, '目标理解错了，回到第一步')
})

test('adding context to the current step reruns it in place', async () => {
  const ctx = setup(room())
  const result = await ctx.stages.rewind(ctx.room(), { stage: 0, note: '补一句：先看 README' })
  assert.equal(result.ok, true)
  assert.equal(ctx.room().stages[0].state, 'active')
  assert.equal(ctx.calls[0].index, 0)
  assert.equal(ctx.calls[0].note, '补一句：先看 README')
  const markers = ctx.messages.filter(message => message.kind === 'rework')
  assert.equal(markers[0].text, '补一句：先看 README')
  assert.equal(markers[0].meta.source, 'rewind')
})

test('rewind needs a note, refuses pending steps, and can reopen a decision node', () => {
  const ctx = setup(room())
  assert.equal(ctx.stages.rewind(ctx.room(), { stage: 0, note: '' }).ok, false)
  const pending = room({
    stages: [
      { title: '实现', kind: 'deliverable', state: 'active', deliverable: 'ship it' },
      { title: '补一条', kind: 'deliverable', state: 'pending', deliverable: 'ship it' },
    ],
  })
  assert.match(ctx.stages.rewind(pending, { stage: 1, note: 'x' }).error, /还没开始/)
  const decision = room({ stages: [{ title: '定方向', kind: 'decision', state: 'passed' }] })
  const reopened = ctx.stages.rewind(decision, { stage: 0, note: '重新对一下方向' })
  assert.equal(reopened.ok, true)
  assert.equal(reopened.body.room.stages[0].state, 'active')
})

test('rewinding a delivered room reopens it without losing the first step base', async () => {
  const ctx = setup(room({
    stageBases: { 0: 'base-0', 1: 'base-1' },
    stages: [
      { title: '实现', kind: 'deliverable', state: 'passed', deliverable: 'ship it' },
      { title: '验收与结论', kind: 'decision', state: 'passed' },
    ],
  }))
  const result = await ctx.stages.rewind(ctx.room(), { stage: 0, note: '再补一处' })
  assert.equal(result.ok, true)
  assert.deepEqual(ctx.room().stages.map(stage => stage.state), ['active', 'pending'])
  assert.deepEqual(ctx.room().stageBases, { 0: 'base-0' })
  assert.equal(ctx.room().state, 'active')
})

test('accepting the last work stage also confirms the system conclusion', () => {
  const ctx = setup(room({ live: false, roomType: 'studio', verifiers: ['verifier'] }))
  ctx.messages.push({ id: 'e-1', seq: 1, kind: 'evidence', meta: { stage: 0, kind: 'result', proof: { status: 'verified', exit: 0, weak: false } } })
  ctx.messages.push({ id: 'v-1', seq: 2, kind: 'verdict', authorId: 'verifier', meta: { stage: 0, pass: true, evidenceId: 'e-1' } })
  ctx.store.writeAssignment({
    id: 'as-work', roomId: 'room-1', stageIndex: 0, toMemberId: 'worker', reason: 'dispatch',
    brief: {}, status: 'reported', context: {}, flags: {},
  })
  const result = ctx.stages.accept(ctx.room(), { stage: 0 })
  assert.equal(result.ok, true)
  assert.equal(ctx.store.readAssignment('as-work').status, 'passed')
  assert.equal(ctx.messages.some(message => message.kind === 'stage_conclusion'), false)
  assert.equal(ctx.room().stages[1].state, 'passed')
  // 纯聊天：最后一步通过后房间保持打开，不再收尾。
  assert.equal(ctx.room().state, 'active')
  // 阶段状态已经说明结果；系统不再写一条同义的 gate 小字。
  assert.equal(ctx.messages.some(message => message.meta?.kind === 'gate'), false)
})





test('a studio cannot sign without a Verifier PASS', () => {
  const ctx = setup(room({
    live: false,
    roomType: 'studio',
        verifiers: ['verifier'],
    stages: [{ title: '实现', kind: 'deliverable', state: 'active', deliverable: 'ship it' }],
  }))
  const result = ctx.stages.accept(ctx.room(), { stage: 0 })
  assert.equal(result.ok, false)
  assert.match(result.error, /交回结果|验收通过|回报/)
  assert.equal(ctx.room().stages[0].state, 'active')
})

test('a force flag cannot sign without a Verifier PASS', () => {
  const ctx = setup(room({
    live: false,
    roomType: 'studio',
        verifiers: ['verifier'],
    stages: [{ title: '验收与结论', kind: 'decision', state: 'active' }],
  }))
  const result = ctx.stages.accept(ctx.room(), { stage: 0, force: true })
  assert.equal(result.ok, false)
  assert.match(result.error, /交回结果|验收通过|回报/)
  assert.equal(ctx.room().stages[0].state, 'active')
})

test('accepting a work stage writes a stage conclusion before the next stage starts', () => {
  const ctx = setup(room({
    live: false,
    roomType: 'studio',
        verifiers: ['verifier'],
    stages: [
      { title: '实现', kind: 'deliverable', state: 'active', deliverable: 'ship it', tasks: [] },
      { title: '回归', kind: 'deliverable', state: 'pending', deliverable: 'regression pass', tasks: [] },
      { title: '验收与结论', kind: 'decision', state: 'pending' },
    ],
  }))
  ctx.messages.push({ id: 'e-1', seq: 1, kind: 'evidence', meta: { stage: 0, kind: 'result', proof: { status: 'verified', exit: 0, weak: false }, files: ['src/a.js', 'src/a.test.js'] } })
  ctx.messages.push({ id: 'v-1', seq: 2, kind: 'verdict', authorId: 'verifier', meta: { stage: 0, pass: true, evidenceId: 'e-1' } })
  const result = ctx.stages.accept(ctx.room(), { stage: 0 })
  assert.equal(result.ok, true)
  const conclusion = ctx.messages.find(message => message.kind === 'stage_conclusion')
  assert.ok(conclusion)
  assert.equal(conclusion.meta.stage, 0)
  assert.equal(conclusion.meta.next, '回归')
  assert.deepEqual(conclusion.meta.verdicts, [{ name: 'verifier', pass: true }])
  assert.equal(ctx.room().stages[1].state, 'active')
})

test('accepting an intermediate stage starts the next one by itself', async () => {
  const ctx = setup(room({
    roomType: 'studio',
        stages: [
      { title: '实现', kind: 'deliverable', state: 'active', deliverable: 'ship it', tasks: [] },
      { title: '回归', kind: 'deliverable', state: 'pending', deliverable: 'regression pass', tasks: [] },
      { title: '验收与结论', kind: 'decision', state: 'pending' },
    ],
  }))
  ctx.messages.push({ id: 'e-1', seq: 1, kind: 'evidence', meta: { stage: 0, kind: 'result', proof: { status: 'verified', exit: 0, weak: false }, files: ['src/a.js', 'src/a.test.js'] } })
  ctx.messages.push({ id: 'v-1', seq: 2, kind: 'verdict', authorId: 'verifier', meta: { stage: 0, pass: true, evidenceId: 'e-1' } })
  const result = ctx.stages.accept(ctx.room(), { stage: 0 })
  assert.equal(result.ok, true)
  await Promise.resolve()
  assert.deepEqual(ctx.calls.filter(call => call.startStage !== undefined), [{ startStage: 1 }])
})

test('the last vote with no qualified verifier is confirmed by the person and recorded', () => {
  const ctx = setup(room({ live: false, roomType: 'studio', verifiers: ['verifier'], pendingSignoff: { stage: 0 } }))
  ctx.messages.push({ id: 'e-1', seq: 1, kind: 'evidence', meta: { stage: 0, kind: 'result', proof: { status: 'verified', exit: 0, weak: false } } })
  ctx.messages.push({ id: 'v-1', seq: 2, kind: 'verdict', authorId: 'verifier', meta: { stage: 0, pass: true, evidenceId: 'e-1', advisory: true } })
  const result = ctx.stages.accept(ctx.room(), { stage: 0, humanRelease: true })
  assert.equal(result.ok, true)
  assert.equal(ctx.room().humanSignoff?.[0]?.reason, 'advisory')
  assert.equal(ctx.room().pendingSignoff, undefined)
  assert.equal(ctx.room().stages[0].state, 'passed')
  assert.ok(ctx.messages.some(message => message.meta?.kind === 'human_signoff'))
})

test('a high-risk completion still confirms the record-less signoff', () => {
  const ctx = setup(room({
    live: false,
    roomType: 'studio',
    verifiers: ['verifier'],
    highRisk: true,
    independence: 'none',
    pendingSignoff: { stage: 0, reason: 'advisory' },
  }))
  ctx.messages.push({ id: 'e-1', seq: 1, kind: 'evidence', meta: { stage: 0, kind: 'result', proof: { status: 'verified', exit: 0, weak: false } } })
  ctx.messages.push({ id: 'v-1', seq: 2, kind: 'verdict', authorId: 'verifier', meta: { stage: 0, pass: true, evidenceId: 'e-1', advisory: true } })
  const result = ctx.stages.accept(ctx.room(), { stage: 0, humanRelease: true })
  assert.equal(result.ok, true)
  assert.equal(ctx.room().humanSignoff?.[0]?.reason, 'advisory')
  assert.ok(ctx.messages.some(message => message.meta?.kind === 'human_signoff' && message.meta?.reason === 'advisory'))
})

test('a system auto-advance of an advisory step does not claim a human signoff', () => {
  const ctx = setup(room({
    live: false,
    roomType: 'studio',
    verifiers: ['verifier'],
    stages: [
      { title: '实现', kind: 'deliverable', state: 'active', deliverable: 'ship it', tasks: [] },
      { title: '回归', kind: 'deliverable', state: 'pending', deliverable: 'regression', tasks: [] },
      { title: '验收与结论', kind: 'decision', state: 'pending' },
    ],
  }))
  ctx.messages.push({ id: 'e-1', seq: 1, kind: 'evidence', meta: { stage: 0, kind: 'result', proof: { status: 'verified', exit: 0, weak: false } } })
  ctx.messages.push({ id: 'v-1', seq: 2, kind: 'verdict', authorId: 'verifier', meta: { stage: 0, pass: true, evidenceId: 'e-1', advisory: true } })
  const result = ctx.stages.accept(ctx.room(), { stage: 0, by: 'system' })
  assert.equal(result.ok, true)
  assert.equal(ctx.room().humanSignoff, undefined)
  assert.equal(ctx.messages.some(message => message.meta?.kind === 'human_signoff'), false)
})

test('a rework from the completion card clears the pending signoff', async () => {
  const ctx = setup(room({ live: false, roomType: 'studio', verifiers: ['verifier'], pendingSignoff: { stage: 0 } }))
  const result = await ctx.stages.rework(ctx.room(), { stage: 0, note: '再改一处' })
  assert.equal(result.ok, true)
  assert.equal(ctx.room().pendingSignoff, undefined)
})

test('a human can release a rejected step, and the room says so', () => {
  const base = room({
    live: false,
    roomType: 'studio',
    verifiers: ['verifier'],
    members: [{ id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', name: '验收员' } }],
    stages: [{ title: '实现', kind: 'deliverable', state: 'active', deliverable: 'ship it' }],
  })
  const withMessages = () => setup(base)
  const ctx = withMessages()
  ctx.messages.push({ id: 'e-1', seq: 1, kind: 'evidence', meta: { stage: 0, kind: 'result', proof: { status: 'verified', exit: 0, weak: false } } })
  ctx.messages.push({ id: 'v-1', seq: 2, kind: 'verdict', authorId: 'verifier', meta: { stage: 0, pass: false, evidenceId: 'e-1' } })

  // 默认：退回就签不了。
  const refused = ctx.stages.accept(ctx.room(), { stage: 0, force: true })
  assert.equal(refused.ok, false)
  assert.match(refused.error, /退回/)

  // 人点了“直接判通过”：签掉，并留一条放行记录；验收员的退回仍在。
  const released = ctx.stages.accept(ctx.room(), { stage: 0, force: true, humanRelease: true })
  assert.equal(released.ok, true)
  assert.equal(released.body.released, true)
  assert.equal(ctx.room().stages[0].state, 'passed')
  const record = ctx.messages.find(message => message.meta?.kind === 'human_release')
  assert.ok(record, '放行要留一条房里能看到的记录')
  assert.match(record.text, /放行/)
  assert.ok(ctx.messages.some(message => message.kind === 'verdict' && message.meta?.pass === false), '退回记录原样留着')
})
