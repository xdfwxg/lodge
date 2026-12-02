import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createStore } from '../../../store.js'
import { registerWorkspaceProvider } from '../../../workspace/index.js'
import { createAssignment, markSubmitted, recordFact } from '../../../assignments.js'
import { createStageStarter } from './stage.js'

const setup = () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'lodge-timeout-'))
  const repo = mkdtempSync(join(tmpdir(), 'lodge-timeout-repo-'))
  const store = createStore({ dataDir })
  store.writeRoom({
    id: 'room-1',
    kind: 'room',
    roomType: 'studio',
    name: '超时',
    goal: '验证超时收口',
    state: 'active',
    live: true,
    repoPath: repo,
    sourceRepo: repo,
    leadMemberId: 'lead',
    stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
    members: [
      { id: 'lead', name: '规划师', role: 'lead', roleKind: 'planner' },
      { id: 'worker', name: '执行官', role: 'worker', roleKind: 'executor' },
      { id: 'worker-2', name: '执行官二', role: 'worker', roleKind: 'executor' },
    ],
  })
  return { dataDir, repo, store }
}

const dispatch = (store, toMemberId, status = 'sent') => {
  const created = createAssignment({
    store,
    roomId: 'room-1',
    stageIndex: 0,
    fromMemberId: 'lead',
    toMemberId,
    reason: 'dispatch',
    status,
  })
  if (status === 'sent') return recordFact(store, created.id, { sentAt: 1 }) ?? created
  if (status === 'reported') {
    recordFact(store, created.id, { sentAt: 1 })
    return recordFact(store, created.id, { submittedAt: 1 }) ?? created
  }
  if (status === 'failed') return recordFact(store, created.id, { closedAt: 1, closeReason: 'failed' }) ?? created
  return created
}

const waitFor = async (check, label, tries = 100) => {
  for (let at = 0; at < tries; at += 1) {
    if (await check()) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error(`timeout: ${label}`)
}

test('a platform retry sends the work again instead of asking the planner', async () => {
  // 真房两次：执行官回合没交回结果，平台写「平台再派一次」，然后什么都没有——
  // 房间干等到派活超时（十五分钟）。重派没有新决定可补，直接发给执行官。
  const ctx = setup()
  registerWorkspaceProvider('test-retry', {
    capabilities: () => ({}),
    head: () => 'test-head',
    manifest: () => [],
  })
  ctx.store.updateRoom('room-1', current => {
    current.workspace = { provider: 'test-retry' }
    return { events: [] }
  })
  try {
    const calls = []
    const starter = createStageStarter({
      store: ctx.store,
      roomId: 'room-1',
      emit: () => {},
      handoff: { trigger: async payload => { calls.push(payload); return { id: 'a-retry' } } },
      askPlanner: async () => { calls.push({ planner: true }) },
      integrate: async () => {},
      enqueue: task => task(),
    })
    await starter.startStage(ctx.store.readRoom('room-1'), 0, { only: ['worker'], rework: true, beat: { attempt: 1 } })
    assert.equal(calls.some(item => item.planner === true), false, 'no planner turn for a plain retry')
    const handoff = calls.find(item => item.to === 'worker')
    assert.ok(handoff, 'the retry really hands the work to the executor')
    assert.equal(handoff.reason, 'rework')
    // 两次重派必须产生两个不同的交接身份：键由账本事实（第几次重试）派生，调用方不拼字符串。
    await starter.startStage(ctx.store.readRoom('room-1'), 0, { only: ['worker'], rework: true, beat: { attempt: 2 } })
    const retries = calls.filter(item => item.to === 'worker')
    assert.equal(retries.length, 2)
    assert.notDeepEqual(retries[0].beat, retries[1].beat)
  } finally {
    ctx.store.db.close()
    rmSync(ctx.dataDir, { recursive: true, force: true })
    rmSync(ctx.repo, { recursive: true, force: true })
  }
})

test('a stage deadline measures silence: a member that keeps working is not stopped', async () => {
  const ctx = setup()
  try {
    const assignment = dispatch(ctx.store, 'worker')
    const starter = createStageStarter({
      store: ctx.store,
      roomId: 'room-1',
      emit: () => {},
      integrate: async () => {},
      enqueue: task => task(),
      timeoutMs: 120,
    })
    starter.watchStageTimeout(0)
    await new Promise(resolve => setTimeout(resolve, 60))
    // 第一拍到点前，成员还在跑工具：这不是超时，只是慢。
    ctx.store.appendMessage('room-1', { kind: 'activity', authorId: 'worker', text: 'bash', meta: { tool: 'bash', ok: true } })
    await new Promise(resolve => setTimeout(resolve, 140))
    assert.equal(typeof ctx.store.readAssignment(assignment.id).sentAt, 'number')
    assert.equal(ctx.store.readRoom('room-1').blocked, undefined)
    assert.ok(!ctx.store.readMessages('room-1').some(message => /超时了/.test(message.text ?? '')))
    assert.ok(
      ctx.store.readWork('room-1').some(item => item.kind === 'stage.deadline' && item.status === 'pending' && /:1$/.test(item.id)),
      '续期排了一条新的截止项',
    )

    // 真静下来之后才收口：同一套判定，不是永不过期。
    await waitFor(() => ctx.store.readRoom('room-1').blocked?.reason === 'timeout', '静默之后收口')
    assert.equal(ctx.store.readAssignment(assignment.id).closeReason, 'failed')
    assert.equal(ctx.store.readWork('room-1').some(item => item.kind === 'stage.deadline' && item.status === 'pending'), false)
  } finally {
    ctx.store.db.close()
    rmSync(ctx.dataDir, { recursive: true, force: true })
    rmSync(ctx.repo, { recursive: true, force: true })
  }
})

test('an assignment whose member is still working is renewed, not failed', async () => {
  const ctx = setup()
  try {
    const assignment = dispatch(ctx.store, 'worker')
    const starter = createStageStarter({
      store: ctx.store,
      roomId: 'room-1',
      emit: () => {},
      integrate: async () => {},
      enqueue: task => task(),
      leaseMs: 120,
    })
    ctx.store.appendMessage('room-1', { kind: 'chat', authorId: 'worker', text: '在跑测试，等结果。' })
    assert.equal(starter.expireAssignment(assignment.id), true)
    assert.equal(typeof ctx.store.readAssignment(assignment.id).sentAt, 'number')
    const pending = ctx.store.readWork('room-1').filter(item => item.kind === 'assignment.lease' && item.status === 'pending')
    assert.equal(pending.length, 1, '续租排了一条新的到期项')
    assert.match(pending[0].id, /:1$/)

    // 之后真静了这么久：同样的检查会停掉这位成员。
    await new Promise(resolve => setTimeout(resolve, 150))
    assert.equal(starter.expireAssignment(assignment.id), true)
    assert.equal(ctx.store.readAssignment(assignment.id).closeReason, 'failed')
    assert.ok(ctx.store.readMessages('room-1').some(message => /长时间没有进展/.test(message.text ?? '')))
  } finally {
    ctx.store.db.close()
    rmSync(ctx.dataDir, { recursive: true, force: true })
    rmSync(ctx.repo, { recursive: true, force: true })
  }
})

test('a timed-out stage fails the open assignment and blocks for the human', async () => {
  const ctx = setup()
  try {
    const assignment = dispatch(ctx.store, 'worker')
    const starter = createStageStarter({
      store: ctx.store,
      roomId: 'room-1',
      emit: () => {},
      integrate: async () => {},
      enqueue: task => task(),
      timeoutMs: 20,
    })
    assert.equal(starter.watchStageTimeout(0), true)
    const queued = ctx.store.readWork('room-1').find(item => item.kind === 'stage.deadline')
    assert.equal(queued.status, 'pending')
    assert.equal(queued.payload.stage, 0)
    await new Promise(resolve => setTimeout(resolve, 80))
    assert.equal(ctx.store.readWork('room-1').find(item => item.kind === 'stage.deadline').status, 'cancelled')
    assert.equal(ctx.store.readAssignment(assignment.id).closeReason, 'failed')
    const room = ctx.store.readRoom('room-1')
    assert.equal(room.blocked.reason, 'timeout')
    assert.equal(room.blocked.stage, 0)
    assert.ok(ctx.store.readMessages('room-1').some(message => /超时了/.test(message.text ?? '')))
  } finally {
    ctx.store.db.close()
    rmSync(ctx.dataDir, { recursive: true, force: true })
    rmSync(ctx.repo, { recursive: true, force: true })
  }
})

test('a timeout actually stops the member, not just its assignment', async () => {
  const ctx = setup()
  try {
    dispatch(ctx.store, 'worker')
    const stopped = []
    const starter = createStageStarter({
      store: ctx.store,
      roomId: 'room-1',
      emit: () => {},
      integrate: async () => {},
      enqueue: task => task(),
      interrupt: memberId => stopped.push(memberId),
      timeoutMs: 20,
    })
    starter.watchStageTimeout(0)
    await new Promise(resolve => setTimeout(resolve, 80))
    // 判了超时还要真的停人：否则状态说“已停下”，进程还在烧额度。
    assert.deepEqual(stopped, ['worker'])
  } finally {
    ctx.store.db.close()
    rmSync(ctx.dataDir, { recursive: true, force: true })
    rmSync(ctx.repo, { recursive: true, force: true })
  }
})

test('an expired assignment stops only that member and keeps the stage waiting', () => {
  const ctx = setup()
  try {
    const first = dispatch(ctx.store, 'worker')
    const second = dispatch(ctx.store, 'worker-2')
    const starter = createStageStarter({
      store: ctx.store,
      roomId: 'room-1',
      emit: () => {},
      integrate: async () => {},
      enqueue: task => task(),
    })
    assert.equal(starter.watchStageTimeout(0), true)
    assert.equal(starter.expireAssignment(first.id), true)
    assert.equal(ctx.store.readAssignment(first.id).closeReason, 'failed')
    assert.equal(typeof ctx.store.readAssignment(second.id).sentAt, 'number')
    assert.equal(ctx.store.readRoom('room-1').blocked, undefined)
    assert.equal(ctx.store.readWork('room-1').find(item => item.kind === 'stage.deadline').status, 'pending')

    assert.equal(starter.expireAssignment(second.id), true)
    const room = ctx.store.readRoom('room-1')
    assert.equal(room.blocked.reason, 'timeout')
    assert.equal(room.blocked.source, 'lease')
    assert.equal(ctx.store.readWork('room-1').find(item => item.kind === 'stage.deadline').status, 'cancelled')
    assert.ok(ctx.store.readMessages('room-1').some(message => /长时间没有进展/.test(message.text ?? '')))
  } finally {
    ctx.store.db.close()
    rmSync(ctx.dataDir, { recursive: true, force: true })
    rmSync(ctx.repo, { recursive: true, force: true })
  }
})

test('an expired assignment still integrates the members that did report', async () => {
  const ctx = setup()
  try {
    const reported = dispatch(ctx.store, 'worker')
    markSubmitted(ctx.store, reported.id)
    const stalled = dispatch(ctx.store, 'worker-2')
    const integrated = []
    const starter = createStageStarter({
      store: ctx.store,
      roomId: 'room-1',
      emit: () => {},
      integrate: async options => integrated.push(options),
      enqueue: task => task(),
    })
    assert.equal(starter.expireAssignment(stalled.id), true)
    assert.equal(integrated.length, 1)
    assert.deepEqual(integrated[0].workers, ['worker'])
    assert.deepEqual(integrated[0].failed, ['worker-2'])
  } finally {
    ctx.store.db.close()
    rmSync(ctx.dataDir, { recursive: true, force: true })
    rmSync(ctx.repo, { recursive: true, force: true })
  }
})

test('a timed-out stage integrates the members that did report', async () => {
  const ctx = setup()
  try {
    const done = dispatch(ctx.store, 'worker')
    markSubmitted(ctx.store, done.id)
    dispatch(ctx.store, 'worker-2')
    const integrated = []
    const starter = createStageStarter({
      store: ctx.store,
      roomId: 'room-1',
      emit: () => {},
      integrate: async args => { integrated.push(args) },
      enqueue: task => task(),
      timeoutMs: 20,
    })
    starter.watchStageTimeout(0)
    await new Promise(resolve => setTimeout(resolve, 80))
    assert.equal(integrated.length, 1)
    assert.deepEqual(integrated[0].workers, ['worker'])
    assert.deepEqual(integrated[0].failed, ['worker-2'])
  } finally {
    ctx.store.db.close()
    rmSync(ctx.dataDir, { recursive: true, force: true })
    rmSync(ctx.repo, { recursive: true, force: true })
  }
})

test('running out of budget pauses the room, not just the round', async () => {
  const { dataDir, repo, store } = setup()
  try {
    store.updateRound('room-1', current => {
      current.budgetMicroUsd = 1000
      current.usage = { costMicroUsd: 1000, costStatus: 'known' }
      return { events: [] }
    })
    // 额度用完时暂停的是房间；这条只守住“真的暂停了”，写在哪一层由 store 的路由决定。
    const starter = createStageStarter({
      store,
      roomId: 'room-1',
      emit: () => {},
      integrate: async () => {},
      enqueue: fn => fn(),
    })
    await starter.startStage(store.readRoom('room-1'), 0)
    const room = store.readRoom('room-1')
    assert.equal(room.state, 'paused')
    assert.equal(room.pauseReason, 'budget')
  } finally {
    store.db.close()
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(repo, { recursive: true, force: true })
  }
})

test('a dispatch leaves the contract examples in the executor work copy', async () => {
  // 交回时 gate 要按契约例子自查：例子得先放进执行官自己的副本里，
  // 不然模型只能等复核判红，再把活推回规划师。
  const ctx = setup()
  const copy = mkdtempSync(join(tmpdir(), 'lodge-dispatch-copy-'))
  registerWorkspaceProvider('test-dispatch-context', {
    capabilities: () => ({}),
    head: () => 'test-head',
    manifest: () => [],
  })
  ctx.store.updateRoom('room-1', current => {
    current.workspace = { provider: 'test-dispatch-context' }
    current.worktrees = { worker: copy, 'worker-2': copy }
    return { events: [] }
  })
  ctx.store.updateRound('room-1', current => {
    current.plan = {
      contract: {
        outcomes: [{
          id: 'c1',
          statement: '打印 ok',
          acceptance: { kind: 'evidence', examples: [{ input: 'printf "ok\\n"', expect: 'ok' }] },
        }],
      },
    }
    current.stages = [{ title: '实现', kind: 'deliverable', state: 'active', clauseIds: ['c1'] }]
    return { events: [] }
  })
  try {
    const starter = createStageStarter({
      store: ctx.store,
      roomId: 'room-1',
      emit: () => {},
      handoff: { trigger: async () => ({ id: 'a-context' }) },
      integrate: async () => {},
      enqueue: task => task(),
    })
    await starter.startStage(ctx.store.readRoom('room-1'), 0, { only: ['worker'], beat: { attempt: 1 } })
    const context = JSON.parse(readFileSync(join(copy, '.crew', 'gate-context.json'), 'utf8'))
    assert.equal(context.stage, 0)
    assert.deepEqual(context.requirements, [{
      id: 'c1',
      statement: '打印 ok',
      examples: [{ input: 'printf "ok\\n"', expect: 'ok' }],
    }])
  } finally {
    ctx.store.db.close()
    rmSync(ctx.dataDir, { recursive: true, force: true })
    rmSync(ctx.repo, { recursive: true, force: true })
    rmSync(copy, { recursive: true, force: true })
  }
})
