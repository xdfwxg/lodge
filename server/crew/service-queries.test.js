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
  assert.deepEqual(limits, [400, 3], '打开的那间读详情，其余只读最近几条摘要')
  assert.deepEqual(assignmentLimits, [200, 40])

  const detail = queries.roomState('room-1')
  assert.equal(detail.ok, true)
  assert.equal(detail.body.room.id, 'room-1')
  assert.equal(queries.roomState('room-missing').ok, false)
})
