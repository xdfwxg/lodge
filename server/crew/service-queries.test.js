import assert from 'node:assert/strict'
import test from 'node:test'
import { createServiceQueries } from './service-queries.js'

const serviceOf = () => createServiceQueries({
  store: {},
  engine: { health: async () => ({ ok: true }) },
  roles: null,
  roomFiles: null,
  files: null,
})

test('health says whether the verifier probe can inject a defect', async () => {
  const previous = process.env.LODGE_PROBE_REVIEW_PATCH_DIR
  try {
    delete process.env.LODGE_PROBE_REVIEW_PATCH_DIR
    assert.equal((await serviceOf().health()).body.probes.reviewPatch, false)
    process.env.LODGE_PROBE_REVIEW_PATCH_DIR = '/tmp/lodge-probe-patches'
    assert.equal((await serviceOf().health()).body.probes.reviewPatch, true)
  } finally {
    if (previous === undefined) delete process.env.LODGE_PROBE_REVIEW_PATCH_DIR
    else process.env.LODGE_PROBE_REVIEW_PATCH_DIR = previous
  }
})

test('the state list reads summaries; an open room gets the full history', async () => {
  const limits = []
  const assignmentLimits = []
  const room = {
    id: 'room-1',
    kind: 'room',
    roomType: 'chat',
    name: '一间房',
    state: 'idle',
    members: [],
    stages: [],
    messages: [],
  }
  const queries = createServiceQueries({
    store: {
      readRooms: () => [room],
      readRoom: id => (id === room.id ? room : null),
      readRecentMessages: (_id, limit) => { limits.push(limit); return [] },
      readAssignments: (_id, options = {}) => { assignmentLimits.push(options.limit); return [] },
      readWorkRounds: () => [],
      readWorkRoundsByProject: () => [],
      readProjects: () => [],
      readProfile: () => ({ name: '', avatar: null }),
    },
    engine: { instances: async () => [], features: async () => ({ skillsLibrary: false }) },
    roles: null,
    roomFiles: null,
    files: null,
  })
  const full = await queries.state({ openRoomId: 'room-1' })
  assert.equal(full.rooms[0].messagesSummary, undefined)
  const summary = await queries.state()
  assert.equal(summary.rooms[0].messagesSummary, true)
  assert.deepEqual(limits, [400, 200], '打开的那间读详情；摘要读一段给投影，只把最近几条发给界面')
  assert.deepEqual(assignmentLimits, [200, 40])

  const detail = queries.roomState('room-1')
  assert.equal(detail.ok, true)
  assert.equal(detail.body.room.id, 'room-1')
  assert.equal(queries.roomState('room-missing').ok, false)
})

test('opening a room can widen its message window', () => {
  const limits = []
  const room = {
    id: 'room-1',
    kind: 'room',
    roomType: 'chat',
    name: '一间房',
    state: 'idle',
    members: [],
    stages: [],
    messages: [],
  }
  const queries = createServiceQueries({
    store: {
      readRoom: () => room,
      readRecentMessages: (_id, limit) => { limits.push(limit); return [] },
      readMessageCount: () => 900,
      readAssignments: () => [],
      readWorkRounds: () => [],
    },
    engine: { instances: async () => [], features: async () => ({ skillsLibrary: false }) },
    roles: null,
    roomFiles: null,
    files: null,
  })
  const wider = queries.roomState('room-1', { messages: 800 })
  assert.equal(wider.body.room.window.messages, 800)
  assert.equal(wider.body.room.window.hasEarlier, true)
  assert.ok(limits.includes(800))
  const all = queries.roomState('room-1', { messages: 99_999 })
  assert.equal(all.body.room.window.messages, 5000)
  assert.equal(all.body.room.window.hasEarlier, false)
})

test('a summary room still projects against enough history to see the verdict', async () => {
  const messages = [
    { id: 'm-verdict', kind: 'verdict', authorId: 'verifier', ts: 2000, meta: { stage: 0, pass: true } },
    ...Array.from({ length: 3 }, (_, index) => ({
      id: `m-system-${index}`, kind: 'system', authorId: 'system', ts: 3000 + index, text: '收尾',
    })),
  ]
  const room = {
    id: 'room-1',
    kind: 'room',
    roomType: 'studio',
    name: '一间房',
    state: 'active',
    members: [{ id: 'verifier', role: 'verifier', roleKind: 'verifier' }],
    stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
    assignments: [],
  }
  const queries = createServiceQueries({
    store: {
      readRooms: () => [room],
      readRoom: id => (id === room.id ? room : null),
      readRecentMessages: (_id, limit) => messages.slice(-limit),
      readAssignments: () => [{
        id: 'as-1', stageIndex: 0, reason: 'dispatch', toMemberId: 'worker',
        sentAt: 1000, submittedAt: 1500, createdAt: 1000,
      }],
      readWorkRounds: () => [],
      readWorkRoundsByProject: () => [],
      readProjects: () => [],
      readProfile: () => ({ name: '', avatar: null }),
    },
    engine: { instances: async () => [], features: async () => ({ skillsLibrary: false }) },
    roles: null,
    roomFiles: null,
    files: null,
  })
  const summary = await queries.state()
  assert.equal(summary.rooms[0].messages.length, 3, '界面只拿到 3 条摘要')
  assert.equal(summary.rooms[0].workState.because, 'review-finished', '投影仍然看得到更早的判定')
})

test('an open room exposes the read-only contract from the package manifest', async () => {
  const hash = `sha256:${'a'.repeat(64)}`
  const room = {
    id: 'room-1',
    kind: 'room',
    roomType: 'studio',
    name: '一间房',
    state: 'active',
    members: [],
    stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
    workRound: { id: 'round-1' },
  }
  const events = [{
    id: 'ev-1',
    seq: 1,
    type: 'task.package',
    at: 1,
    payload: {
      packageSchemaVersion: 1,
      taskContentHash: hash,
      content: {
        schemaVersion: 1,
        roundId: 'round-1',
        stageIndex: 0,
        goal: '把导出做出来',
        stage: { index: 0, title: '实现', deliverable: '能用', kind: 'deliverable' },
        acceptance: [],
        contract: null,
      },
      createdAt: 1,
    },
  }]
  const queries = createServiceQueries({
    store: {
      readRooms: () => [room],
      readRoom: id => (id === room.id ? room : null),
      readRecentMessages: () => [],
      readAssignments: () => [],
      readWorkRounds: () => [],
      readEvents: () => events,
      readProfile: () => ({ name: '', avatar: null }),
    },
    engine: { instances: async () => [], features: async () => ({ skillsLibrary: false }) },
    roles: null,
    roomFiles: null,
    files: null,
  })
  const state = await queries.state({ openRoomId: 'room-1' })
  assert.equal(state.rooms[0].contract.goal, '把导出做出来')
  assert.equal(state.rooms[0].contract.shortHash, 'aaaaaaaa')
})

test('a historical round carries the contract from its own manifest', () => {
  const hash = `sha256:${'b'.repeat(64)}`
  const room = {
    id: 'room-1',
    kind: 'room',
    roomType: 'studio',
    name: '一间房',
    state: 'idle',
    members: [],
    stages: [],
  }
  const round = {
    id: 'round-old',
    roomId: 'room-1',
    ordinal: 1,
    status: 'completed',
    name: '旧的一轮',
    goal: '把旧导出做出来',
    stages: [{ title: '实现', kind: 'deliverable', state: 'passed' }],
    completedAt: 10,
  }
  const events = [{
    id: 'ev-old',
    seq: 1,
    roundId: 'round-old',
    type: 'task.package',
    at: 1,
    payload: {
      packageSchemaVersion: 1,
      taskContentHash: hash,
      content: {
        schemaVersion: 1,
        roundId: 'round-old',
        stageIndex: 0,
        goal: '把旧导出做出来',
        stage: { index: 0, title: '实现', deliverable: '能用', kind: 'deliverable' },
        acceptance: [],
        contract: null,
      },
      createdAt: 1,
    },
  }]
  const queries = createServiceQueries({
    store: {
      readRoom: id => (id === room.id ? room : null),
      readWorkRound: (id, roomId) => (id === round.id && roomId === room.id ? round : null),
      readRecentMessages: () => [],
      readAssignments: () => [],
      readWorkRounds: () => [round],
      readEvents: () => events,
      readProfile: () => ({ name: '', avatar: null }),
    },
    engine: { instances: async () => [], features: async () => ({ skillsLibrary: false }) },
    roles: null,
    roomFiles: null,
    files: null,
  })
  const result = queries.roundDetail('room-1', 'round-old')
  assert.equal(result.ok, true)
  assert.equal(result.body.room.contract.goal, '把旧导出做出来')
  assert.equal(result.body.room.contract.shortHash, 'bbbbbbbb')
})

test('an explicit 接入 registers one engine, or says what is missing', async () => {
  const calls = []
  const queries = createServiceQueries({
    store: {},
    engine: {
      instances: async () => [],
      register: async payload => {
        calls.push(payload)
        return [{ id: 'gemini', state: 'available' }]
      },
    },
    roles: null,
    roomFiles: null,
    files: null,
  })
  const missing = await queries.registerEngine({})
  assert.equal(missing.ok, false)
  assert.equal(missing.reason, 'invalid')
  assert.equal(calls.length, 0, 'missing input never runs anything')
  const byId = await queries.registerEngine({ id: ' gemini ' })
  assert.equal(byId.ok, true)
  assert.deepEqual(calls, [{ id: 'gemini' }])
  await queries.registerEngine({ path: ' /usr/local/bin/gemini ' })
  assert.deepEqual(calls[1], { path: '/usr/local/bin/gemini' })
  assert.equal(byId.body.engines[0].id, 'gemini')
})

test('a base without the register endpoint says to upgrade instead of pretending', async () => {
  const queries = createServiceQueries({
    store: {},
    engine: { instances: async () => [] },
    roles: null,
    roomFiles: null,
    files: null,
  })
  const result = await queries.registerEngine({ id: 'gemini' })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'upstream')
  assert.match(result.error, /升级基座/)
})

test('a check reaches the next state request without waiting for the engine cache', async () => {
  let listed = [{ id: 'pi', state: 'available' }]
  const queries = createServiceQueries({
    store: {
      readRooms: () => [],
      readProfile: () => ({ name: '', avatar: null }),
    },
    engine: {
      instances: async () => listed,
      probe: async kinds => {
        listed = listed.map(item => (
          kinds.includes(item.id) ? { ...item, state: 'available' } : item
        ))
        return listed
      },
      features: async () => ({ skillsLibrary: false }),
    },
    roles: null,
    roomFiles: null,
    files: null,
  })
  const before = await queries.state()
  assert.deepEqual(before.engines.map(item => item.id), ['pi'])
  // 底层发现结果变了，但状态还吃着短缓存。
  listed = [{ id: 'codex', state: 'unknown' }, ...listed]
  const cached = await queries.state()
  assert.deepEqual(cached.engines.map(item => item.id), ['pi'])
  await queries.checkEngines(['codex'])
  const after = await queries.state()
  assert.deepEqual(after.engines.map(item => item.id), ['codex', 'pi'])
})
