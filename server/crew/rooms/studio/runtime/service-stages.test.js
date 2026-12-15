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

const setup = (initial, { busyReview = false, effects = null } = {}) => {
  let current = initial
  let reviewBusy = busyReview
  let droppedReview = 0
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
    // 终态轮次只能走 reopen 这条路重开；假 store 照真实 store 的行为收口。
    reopenWorkRound: ({ roundId }) => {
      if (current.state !== 'idle') return { room: current, round: current.workRound }
      current = {
        ...structuredClone(current),
        state: 'active',
        idle: false,
        activeRoundId: roundId,
        workRound: current.workRound === undefined ? undefined : { ...current.workRound, status: 'active' },
      }
      delete current.completedAt
      delete current.completedCommit
      return { room: current, round: current.workRound }
    },
    appendMessage: (id, message) => {
      const stored = { id: `m-${messages.length + 1}`, seq: messages.length + 1, ...message }
      messages.push(stored)
      return stored
    },
    ...(effects === null ? {} : {
      appendFacts: ({ effects: batch, actor }) => {
        const saved = batch.map((effect, at) => ({ ...effect, actor, id: `e-${effects.length + at + 1}`, availableAt: 0 }))
        effects.push(...saved)
        return { effects: saved }
      },
    }),
  })
  const calls = []
  const stages = createServiceStages({
    store,
    live: {
      reworkStage: async (target, index, note) => { calls.push({ target, index, note }) },
      isAttached: () => true,
      busyReview: () => reviewBusy,
      dropReview: () => { droppedReview += 1; reviewBusy = false; return true },
      resume: async (id, options) => { calls.push({ resume: id, options }) },
      startStage: async (value, index) => { calls.push({ startStage: index }) },
    },
    emit: () => {},
    completeRoom: value => value,
    roomFiles: { writeGoal: () => {} },
  })
  return { store, stages, room: () => current, messages, calls, drops: () => droppedReview }
}

test('rewind refuses while a verifier is still reviewing', async () => {
  const ctx = setup(room(), { busyReview: true })
  const result = await ctx.stages.rewind(ctx.room(), { stage: 0, note: '再补一句' })
  assert.equal(result.ok, false)
  assert.match(result.error, /验收员还在看/)
})

test('rework records the human objection and re-dispatches the active stage', async () => {
  const ctx = setup(room())
  ctx.store.writeAssignment({
    id: 'as-work', roomId: 'room-1', stageIndex: 0, toMemberId: 'worker', reason: 'dispatch',
    brief: {}, context: {}, })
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
  assert.equal(ctx.store.readAssignment('as-work').closeReason, 'failed')
  assert.equal(ctx.room().lastPlannerDecision ?? null, null)
})

test('retry on a blocked step drops the old review, clears the stop and re-dispatches', async () => {
  const ctx = setup(room({ blocked: { stage: 0, reason: 'timeout', at: 1, text: '这一步超时了' } }), { busyReview: true })
  const result = await ctx.stages.retry(ctx.room(), { stage: 0 })
  assert.equal(result.ok, true)
  assert.equal(ctx.drops(), 1)
  assert.equal(ctx.room().blocked ?? null, null)
  assert.equal(ctx.calls.length, 1)
  assert.equal(ctx.calls[0].index, 0)
})

test('a human rework goes through the persistent queue with its source', async () => {
  const effects = []
  const ctx = setup(room(), { effects })
  ctx.store.writeAssignment({
    id: 'as-work', roomId: 'room-1', stageIndex: 0, toMemberId: 'worker', reason: 'dispatch',
    brief: {}, context: {}, })
  const result = await ctx.stages.rework(ctx.room(), { stage: 0, note: '方向不对' })
  assert.equal(result.ok, true)
  const effect = effects.find(item => item.kind === 'studio.dispatch')
  assert.ok(effect)
  assert.equal(effect.payload.rework, true)
  assert.equal(effect.payload.note, '方向不对')
  // 缺了来源，队列里的重做会被当成验收员退回，执行官和旁白都会说错人。
  assert.equal(effect.payload.source, 'you')
  assert.equal(effect.actor, 'you')
  // 同一拍的身份随效果走：两次重做挨得近时，队列能丢掉旧的那一拍。
  assert.equal(effect.payload.beat.message, 'm-1')
})

test('a human rewind keeps the human source on the queued rework', async () => {
  const effects = []
  const ctx = setup(room({
    stages: [
      { title: '实现', kind: 'deliverable', state: 'passed', deliverable: 'ship it', tasks: [] },
      { title: '回归', kind: 'deliverable', state: 'active', deliverable: 'regress', tasks: [] },
      { title: '验收与结论', kind: 'decision', state: 'pending' },
    ],
  }), { effects })
  const result = await ctx.stages.rewind(ctx.room(), { stage: 0, note: '目标理解错了，回到第一步' })
  assert.equal(result.ok, true)
  const effect = effects.find(item => item.kind === 'studio.dispatch')
  assert.ok(effect)
  assert.equal(effect.payload.rework, true)
  assert.equal(effect.payload.source, 'you')
  assert.equal(effect.actor, 'you')
  // 同一拍的身份随效果走：两次重做挨得近时，队列能丢掉旧的那一拍。
  assert.equal(effect.payload.beat.message, 'm-1')
})

test('a planner tool can rewind while its own turn is busy', async () => {
  const ctx = setup(room({ busyMembers: ['planner'] }))
  const blocked = await ctx.stages.rewind(ctx.room(), { stage: 0, note: '补一句：先看 README' })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.reason, 'conflict')
  const allowed = await ctx.stages.rewind(ctx.room(), { stage: 0, note: '补一句：先看 README' }, { allowBusy: true })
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
    brief: {}, context: {}, })
  ctx.store.writeAssignment({
    id: 'as-next', roomId: 'room-1', stageIndex: 1, toMemberId: 'worker', reason: 'dispatch',
    brief: {}, context: {}, })
  const result = await ctx.stages.rewind(ctx.room(), { stage: 0, note: '目标理解错了，回到第一步' })
  assert.equal(result.ok, true)
  assert.deepEqual(ctx.room().stages.map(stage => stage.state), ['active', 'pending', 'pending'])
  // 退回也会换新的会话边界，成员不能沿用旧记忆重做（假 store 里 room 本身就是轮）。
  assert.equal(ctx.room().sessionEpoch, 1)
  assert.deepEqual(ctx.room().stageBases, { 0: 'base-0' })
  assert.equal(ctx.store.readAssignment('as-old').closeReason, 'failed')
  assert.equal(ctx.store.readAssignment('as-next').closeReason, 'cancelled')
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

test('rewind needs a note, refuses pending steps, and can reopen a decision node', async () => {
  const ctx = setup(room())
  assert.equal((await ctx.stages.rewind(ctx.room(), { stage: 0, note: '' })).ok, false)
  const pending = room({
    stages: [
      { title: '实现', kind: 'deliverable', state: 'active', deliverable: 'ship it' },
      { title: '补一条', kind: 'deliverable', state: 'pending', deliverable: 'ship it' },
    ],
  })
  assert.match((await ctx.stages.rewind(pending, { stage: 1, note: 'x' })).error, /还没开始/)
  const decision = room({ stages: [{ title: '定方向', kind: 'decision', state: 'passed' }] })
  const reopened = await ctx.stages.rewind(decision, { stage: 0, note: '重新对一下方向' })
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
    brief: {}, context: {}, })
  const result = ctx.stages.accept(ctx.room(), { stage: 0 })
  assert.equal(result.ok, true)
  assert.equal(ctx.store.readAssignment('as-work').closeReason, 'passed')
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

test('accepting an intermediate stage queues the next dispatch so a busy base cannot lose it', async () => {
  const effects = []
  const ctx = setup(room({
    roomType: 'studio',
    stages: [
      { title: '实现', kind: 'deliverable', state: 'active', deliverable: 'ship it', tasks: [] },
      { title: '回归', kind: 'deliverable', state: 'pending', deliverable: 'regression pass', tasks: [] },
      { title: '验收与结论', kind: 'decision', state: 'pending' },
    ],
  }), { effects })
  ctx.messages.push({ id: 'e-1', seq: 1, kind: 'evidence', meta: { stage: 0, kind: 'result', proof: { status: 'verified', exit: 0, weak: false }, files: ['src/a.js', 'src/a.test.js'] } })
  ctx.messages.push({ id: 'v-1', seq: 2, kind: 'verdict', authorId: 'verifier', meta: { stage: 0, pass: true, evidenceId: 'e-1' } })
  const result = ctx.stages.accept(ctx.room(), { stage: 0 })
  assert.equal(result.ok, true)
  const effect = effects.find(item => item.kind === 'studio.dispatch')
  assert.ok(effect)
  assert.equal(effect.payload.stageIndex, 1)
  assert.equal(effect.payload.rework, false)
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

test('a delivered room can be sent back after the person looked at it', async () => {
  // 人只事后否决：结果摆出来之后才看得清要不要重做，所以已交付的房间也要能退回。
  const ctx = setup(room({
    live: false,
    roomType: 'studio',
    state: 'idle',
    workRound: { id: 'round-1', status: 'completed' },
  }))
  ctx.room().stages[0].state = 'passed'
  const result = await ctx.stages.rewind(ctx.room(), { stage: 0, note: '看过结果，这一步要重做' })
  assert.equal(result.ok, true, result.error)
  assert.equal(ctx.room().state, 'active')
  assert.equal(ctx.room().workRound?.status, 'active')
  assert.equal(ctx.room().stages[0].state, 'active')
})

test('a delivery blocker on the final accept becomes a blocked stop, not a signoff', () => {
  const ctx = setup(room({ live: false, roomType: 'studio', verifiers: ['verifier'] }))
  ctx.messages.push({
    id: 'e-1',
    seq: 1,
    kind: 'evidence',
    meta: {
      stage: 0,
      kind: 'result',
      proof: { status: 'verified', exit: 0, weak: false },
      outOfBounds: { files: ['tools/outside.mjs'], reverted: [] },
    },
  })
  ctx.messages.push({ id: 'v-1', seq: 2, kind: 'verdict', authorId: 'verifier', meta: { stage: 0, pass: true, evidenceId: 'e-1' } })
  const result = ctx.stages.accept(ctx.room(), { stage: 0 })
  assert.equal(result.ok, false)
  assert.equal(ctx.room().blocked?.reason, 'delivery')
  assert.match(ctx.room().blocked?.text ?? '', /工作包之外/)
})
