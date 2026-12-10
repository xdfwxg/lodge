import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createCrewPorts } from '../../../crew-ports.js'
import { createLiveTurns } from './turns.js'
import { BusinessError } from '../../../result.js'
import { withAssignments } from '../../../testing/room.js'

const ports = createCrewPorts()
const worktree = mkdtempSync(join(tmpdir(), 'lodge-live-turns-'))

const store = messages => withAssignments({
  readRoom: () => ({
    id: 'room-1',
    roomType: 'studio',
    goal: 'ship it',
    stages: [{ title: 'impl', kind: 'deliverable', state: 'active', deliverable: 'ship it' }],
    members: [
      { "id": "verifier", "role": "verifier", "name": "Verifier", "roleKind": "verifier", body: {"kind":"base","name":"Verifier"} },
    ],
    seatRooms: {},
  }),
  readMessages: () => messages,
  readRooms: () => [],
  updateRoom: () => null,
  appendEvent: () => {},
  appendMessage: (roomId, message) => ({ ...message, id: 'm-handoff', seq: 1 }),
})

test('resume starts an active stage by waking the executor', async () => {
  const sent = []
  const room = {
    ...store([]).readRoom(),
    live: true,
    state: 'active',
    busy: false,
    leadMemberId: 'planner',
    members: ['planner', 'worker'],
    workers: ['worker'],
    worktrees: { planner: join(worktree, 'planner'), worker: join(worktree, 'worker') },
    members: [
      { "id": "planner", "role": "lead", "name": "Planner", "roleKind": "planner", body: {"kind":"base","name":"Planner"} },
      { "id": "worker", "role": "worker", "name": "Worker", "roleKind": "executor", body: {"kind":"base","name":"Worker"} },
    ],
    stages: [{ title: 'impl', kind: 'deliverable', state: 'active', deliverable: 'ship it' }],
  }
  const turns = createLiveTurns({
    store: {
      ...store([]),
      readRoom: () => room,
      updateRoom: () => null,
    },
    engine: {},
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (member, text) => {
      sent.push([member, text])
      return { messageId: null }
    },
    files: ports.files,
  })
  await turns.resume()
  assert.equal(sent.length, 1)
  assert.equal(sent[0][0], 'worker')
  assert.match(sent[0][1], /这一步要交付：ship it/)
})

test('resume re-requests a review that was pending before restart', async () => {
  const sent = []
  const room = {
    ...store([]).readRoom(),
    live: true,
    state: 'active',
    busy: false,
    workers: ['worker'],
    verifiers: ['verifier'],
    members: [
      { "id": "worker", "role": "worker", "name": "Worker", "roleKind": "executor", body: {"kind":"base","name":"Worker"} },
      { "id": "verifier", "role": "verifier", "name": "Verifier", "roleKind": "verifier", body: {"kind":"base","name":"Verifier"} },
    ],
    stages: [{ title: 'impl', kind: 'deliverable', state: 'active', deliverable: 'ship it' }],
    usage: { costMicroUsd: 0, budgetMicroUsd: 5_000_000 },
  }
  const evidence = {
    id: 'e1',
    roomType: 'studio',
    kind: 'evidence',
    seq: 1,
    meta: { stage: 0, kind: 'result' },
  }
  const turns = createLiveTurns({
    store: {
      ...store([evidence]),
      readRoom: () => room,
      readMessages: () => [evidence],
      readRooms: () => [room],
      updateRoom: () => null,
    },
    engine: {},
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async member => {
      sent.push(member)
      return { messageId: null }
    },
    files: ports.files,
  })
  await turns.resume()
  assert.deepEqual(sent, ['verifier'])
})

test('resume re-requests a manual review that was pending before restart', async () => {
  const sent = []
  const room = {
    ...store([]).readRoom(),
    live: true,
    state: 'active',
    busy: false,
    workers: ['worker'],
    verifiers: ['verifier'],
    members: [
      { "id": "worker", "role": "worker", "name": "Worker", "roleKind": "executor", body: {"kind":"base","name":"Worker"} },
      { "id": "verifier", "role": "verifier", "name": "Verifier", "roleKind": "verifier", body: {"kind":"base","name":"Verifier"} },
    ],
    stages: [{ title: 'artifact', kind: 'deliverable', state: 'active', deliverable: '一份结果' }],
  }
  const evidence = {
    id: 'e-manual',
    roomType: 'studio',
    kind: 'evidence',
    seq: 1,
    meta: { stage: 0, kind: 'result' },
  }
  const turns = createLiveTurns({
    store: {
      ...store([evidence]),
      readRoom: () => room,
      readMessages: () => [evidence],
      readRooms: () => [room],
      updateRoom: () => null,
    },
    engine: {},
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async member => {
      sent.push(member)
      return { messageId: null }
    },
    files: ports.files,
  })
  await turns.resume()
  assert.deepEqual(sent, ['verifier'])
})

test('resume leaves a busy room alone', async () => {
  let sent = 0
  const room = {
    ...store([]).readRoom(),
    live: true,
    state: 'active',
    busyMembers: ['worker'],
    workers: ['worker'],
    members: [
      { "id": "worker", "role": "worker", "name": "Worker", "roleKind": "executor", body: {"kind":"base","name":"Worker"} },
    ],
    stages: [{ title: 'impl', kind: 'deliverable', state: 'active', deliverable: 'ship it' }],
  }
  const turns = createLiveTurns({
    store: { ...store([]), readRoom: () => room, updateRoom: () => null },
    engine: {},
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => {
      sent += 1
      return { messageId: null }
    },
    files: ports.files,
  })
  await turns.resume()
  assert.equal(sent, 0)
})

test('turns already captured before restart are not captured again', async () => {
  let appended = 0
  const turns = createLiveTurns({
    store: {
      ...store([]),
      appendMessage: () => { appended += 1 },
    },
    engine: {},
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    files: ports.files,
  })
  turns.seed([{ kind: 'evidence', meta: { turnId: 'turn-1' } }])
  await turns.captureTurn({ turnId: 'turn-1', reply: 'done', toolCalls: 1 }, null)
  assert.equal(appended, 0)
})

test('a business rejection from review is a typed failure, not a system error', async () => {
  const base = store([])
  const room = { ...base.readRoom(), state: 'active', activeRoundId: 'round-1' }
  const turns = createLiveTurns({
    store: { ...base, readRoom: () => room },
    engine: {},
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    files: ports.files,
  })
  await assert.rejects(
    turns.requestReview(0),
    error => error instanceof BusinessError && error.reason === 'conflict' && /结果/.test(error.message),
  )
})

test('resume wakes only the assignments that have not reported', async () => {
  const sent = []
  const room = {
    ...store([]).readRoom(),
    live: true,
    state: 'active',
    busy: false,
    leadMemberId: 'planner',
    members: ['planner', 'w1', 'w2'],
    workers: ['w1', 'w2'],
    worktrees: { planner: join(worktree, 'planner'), w1: join(worktree, 'w1'), w2: join(worktree, 'w2') },
    members: [
      { "id": "planner", "role": "lead", "name": "Planner", "roleKind": "planner", body: {"kind":"base","name":"Planner"} },
      { "id": "w1", "role": "worker", "name": "W1", "roleKind": "executor", body: {"kind":"base","name":"W1"} },
      { "id": "w2", "role": "worker", "name": "W2", "roleKind": "executor", body: {"kind":"base","name":"W2"} },
    ],
    orchestration: 'parallel',
    stages: [{ title: 'impl', kind: 'deliverable', state: 'active', deliverable: 'ship it' }],
  }
  const evidence = {
    id: 'e1',
    kind: 'evidence',
    authorId: 'w1',
    seq: 1,
    meta: { stage: 0, kind: 'turn', turnId: 't1' },
  }
  const base = withAssignments({
    readRoom: () => room,
    readMessages: () => [evidence],
    readRooms: () => [room],
    updateRoom: () => null,
    appendEvent: () => {},
    appendMessage: (roomId, message) => ({ ...message, id: 'm-handoff', seq: 2 }),
  })
  for (const worker of ['w1', 'w2']) {
    base.writeAssignment({
      id: `as-${worker}`,
      roomId: 'room-1',
      stageIndex: 0,
      fromMemberId: 'planner',
      toMemberId: worker,
      reason: 'dispatch',
      brief: {},
      context: { parallel: true },
      createdAt: 1,
      updatedAt: 1,
    })
  }
  const turns = createLiveTurns({
    store: base,
    engine: {},
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (member, text) => {
      sent.push([member, text])
      return { messageId: null }
    },
    files: ports.files,
  })
  await turns.resume()
  assert.deepEqual(sent.map(item => item[0]), ['w2'])
  assert.match(sent[0][1], /这一步要交付：ship it/)
})

test('resume does not dispatch a step the planner handed to the human', async () => {
  let sent = 0
  const room = {
    ...store([]).readRoom(),
    live: true,
    state: 'active',
    busy: false,
    workers: ['worker'],
    members: [
      { "id": "worker", "role": "worker", "name": "Worker", "roleKind": "executor", body: {"kind":"base","name":"Worker"} },
    ],
    stages: [{ title: 'impl', kind: 'deliverable', state: 'active', deliverable: 'ship it' }],
    lastPlannerDecision: { stage: 0, kind: 'human', verdictId: 'v1' },
  }
  const turns = createLiveTurns({
    store: { ...store([]), readRoom: () => room, updateRoom: () => null },
    engine: {},
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => {
      sent += 1
      return { messageId: null }
    },
    files: ports.files,
  })
  await turns.resume()
  assert.equal(sent, 0)
})

test('a turn replayed after the round closed changes nothing instead of crashing attach', async () => {
  const events = []
  const base = store([])
  const room = {
    ...base.readRoom(),
    state: 'idle',
    workRound: { id: 'round-1', status: 'completed' },
  }
  const turns = createLiveTurns({
    store: {
      ...base,
      readRoom: () => ({ ...room, members: [] }),
      // 真正的 store 对已结束的轮次直接抛错；这里照原样抛，验证不会再走到这一步。
      updateRound: () => { throw new Error('已结束的轮次不能再改') },
      appendEvent: (roomId, kind, payload) => events.push({ kind, payload }),
    },
    engine: {},
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    files: ports.files,
  })
  await turns.captureTurn({ turnId: 'turn-old', reply: '之前就做完了', usage: { inputTokens: 10 }, toolCalls: 1 }, null)
  assert.equal(events.some(item => item.kind === 'turn.after_round_closed'), true)
  assert.equal(events.some(item => item.kind === 'turn.after_round_closed' && item.payload.turnId === 'turn-old'), true)
})

test('a worker turn the driver stopped is reported once, without a hidden re-dispatch', async () => {
  const sent = []
  const room = {
    id: 'room-1',
    roomType: 'studio',
    state: 'active',
    live: true,
    leadMemberId: 'planner',
    stages: [{ title: 'impl', kind: 'deliverable', state: 'active', deliverable: 'ship it', clauseIds: ['c1'], assignees: ['worker'] }],
    members: [
      { id: 'planner', role: 'lead', name: '规划师', roleKind: 'planner', body: { kind: 'base', ref: 'bot-plan', name: 'Planner' } },
      { id: 'worker', role: 'worker', name: '执行官', roleKind: 'executor', body: { kind: 'base', ref: 'bot-worker', name: 'Worker' } },
      { id: 'verifier', role: 'verifier', name: '验收员', roleKind: 'verifier', body: { kind: 'base', ref: 'bot-ver', name: 'Verifier' } },
    ],
    workers: ['worker'],
    verifiers: ['verifier'],
    workRound: { id: 'round-1', plan: { contract: { outcomes: [] } } },
  }
  // 和真 store 一样：轮次字段写在轮次上，读房间时投影回来。
  const roundState = { id: 'round-1', plan: { contract: { outcomes: [] } } }
  const store = withAssignments({
    readRoom: () => ({ ...room, ...roundState }),
    readMessages: () => store.messages,
    readRooms: () => [],
    updateRoom: () => null,
    updateRound: (_roomId, mutate) => {
      const result = mutate(roundState)
      return result === null ? null : roundState
    },
    appendEvent: () => {},
    appendMessage: (roomId, message) => {
      const stored = { id: `m${store.messages.length + 1}`, ...message }
      store.messages.push(stored)
      return stored
    },
    messages: [],
  })
  store.writeAssignment({
    id: 'a1', roomId: 'room-1', stageIndex: 0, toMemberId: 'worker', fromMemberId: 'planner',
    reason: 'dispatch', sentAt: 1,
  })
  const turns = createLiveTurns({
    store,
    engine: {},
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (member) => {
      sent.push(member)
      return { messageId: `m${sent.length}` }
    },
    files: ports.files,
  })
  const workerSends = () => sent.filter(member => member === 'worker').length
  await turns.captureTurn({ reply: '', turnId: 't-worker-1', toolCalls: 1, stopReason: 'stopped', startedAt: 1000, stopDetail: { kind: 'wall', maxMs: 1_800_000 } }, 'bot-worker')
  // 没跑完就如实收口：不默认新开一拍，房间交给下一步的事件或人。
  assert.equal(workerSends(), 0)
  const stopped = store.messages.find(message => message.meta?.kind === 'turn_stopped')
  assert.ok(stopped)
  assert.match(stopped.text, /超过时间上限 30 分钟/, '停因说清是哪一种时钟')
  assert.deepEqual(stopped.meta.detail, { kind: 'wall', maxMs: 1_800_000 })
  assert.equal(store.messages.some(message => message.meta?.kind === 'turn_retried'), false)

  // 继续同一份活：不新开 assignment，也不偷偷重派；还是那条交接、那一条义务。
  await turns.resume()
  assert.deepEqual(store.readAssignments('room-1').map(item => item.id), ['a1'])
  assert.equal(workerSends(), 0)
})
