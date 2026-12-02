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
