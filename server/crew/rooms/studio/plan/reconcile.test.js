import assert from 'node:assert/strict'
import test from 'node:test'
import { createReconciler, reconcileRoom } from './reconcile.js'

const room = ({
  id = 'room-1',
  state = 'active',
  assignments = [],
  worktrees = {},
  members = [{ id: 'worker', name: '执行官', role: 'worker', roleKind: 'executor' }],
  lastProgressAt = 1_000,
} = {}) => ({
  id,
  roomType: 'studio',
  state,
  sourceRepo: '/repo',
  lastProgressAt,
  stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
  assignments,
  approvals: [],
  members,
  worktrees,
})

const storeOf = (rooms, { assignments = {}, messages = {} } = {}) => {
  const events = []
  const texts = []
  return {
    readRooms: () => rooms,
    readAssignments: roomId => assignments[roomId] ?? [],
    readMessages: roomId => messages[roomId] ?? [],
    appendEvent: (roomId, type, payload) => { events.push({ roomId, type, payload }) },
    appendMessage: (roomId, message) => { texts.push({ roomId, ...message }) },
    events,
    texts,
  }
}

const sent = (at, extra = {}) => ({
  id: 'a1',
  stageIndex: 0,
  toMemberId: 'worker',
  status: 'sent',
  reason: 'dispatch',
  sentAt: at,
  createdAt: at,
  ...extra,
})

test('a handoff the member never picked up is caught against the world, not the ledger', () => {
  // 真房：账本写着 sent，世界没有回合、没有动静；旧的审计读的也是账本，所以一直没响。
  const now = 10 * 60_000
  const handout = sent(now - 5 * 60_000)
  const store = storeOf([room({ assignments: [handout] })])
  const found = createReconciler({ store, now: () => now, probe: () => 'ok', repair: () => false }).audit()
  assert.equal(found.length, 1)
  assert.equal(found[0].reason, 'lost-handoff')
  assert.equal(store.events[0].type, 'state.violation')
  assert.equal(store.events[0].payload.reason, 'lost-handoff')
  assert.match(store.texts[0].text, /交给执行官的活两分钟没有动静/)
})

test('a member that is busy, or spoke a moment ago, is not called lost', () => {
  const now = 10 * 60_000
  const handout = sent(now - 5 * 60_000)
  // 没有回合、没有动静：就是丢了。
  assert.notEqual(reconcileRoom({
    room: room({ assignments: [handout] }),
    assignments: [handout],
    messages: [],
    now,
    probe: () => 'ok',
  }).lost, null)
  // 基座说这一位在忙。
  const busy = { ...room({ assignments: [handout] }), busyMembers: ['worker'] }
  assert.equal(reconcileRoom({ room: busy, assignments: [handout], messages: [], now, probe: () => 'ok' }).lost, null)
  // 一分钟前说过话。
  assert.equal(reconcileRoom({
    room: room({ assignments: [handout] }),
    assignments: [handout],
    messages: [{ id: 'm1', authorId: 'worker', ts: now - 60_000, meta: {} }],
    now,
    probe: () => 'ok',
  }).lost, null)
})

test('a broken verifier copy is rebuilt; a broken worker copy is only reported', () => {
  const now = 10 * 60_000
  const members = [
    { id: 'worker', name: '执行官', role: 'worker', roleKind: 'executor' },
    { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier' },
  ]
  const store = storeOf([
    room({ members, worktrees: { worker: '/w', verifier: '/v' }, lastProgressAt: now }),
  ])
  const repaired = []
  const found = createReconciler({
    store,
    now: () => now,
    probe: (_room, path) => (path === '/v' ? 'broken' : 'missing'),
    repair: (_room, path) => { repaired.push(path); return true },
  }).audit()
  assert.equal(repaired.includes('/v'), true, '派生副本就地重建')
  assert.equal(repaired.includes('/w'), false, '执行官的工作副本不删')
  const types = store.events.map(event => event.type).sort()
  assert.deepEqual(types, ['state.repaired', 'state.violation'])
  assert.ok(store.texts.some(item => /复核副本坏了，平台已经按仓库重建/.test(item.text)))
  assert.ok(store.texts.some(item => /工作副本打不开了/.test(item.text)))
  assert.equal(found.length, 2)
})

test('a quiet stage with nothing in flight is still the last resort', () => {
  const now = 10 * 60_000
  const store = storeOf([room()], {})
  const found = createReconciler({ store, now: () => now, probe: () => 'ok' }).audit()
  assert.equal(found[0].reason, 'stalled-stage')
  assert.match(store.texts[0].text, /第 1 步停住了/)
})

test('one episode is reported once; a recovered room can report again', () => {
  const now = 10 * 60_000
  const handout = sent(now - 5 * 60_000)
  const rooms = [room({ assignments: [handout] })]
  const store = storeOf(rooms)
  const reconciler = createReconciler({ store, now: () => now, probe: () => 'ok' })
  reconciler.audit()
  reconciler.audit()
  assert.equal(store.texts.length, 1)
  // 房间活了（交接没了、进度是新的）：同一段问题结束。
  store.readRooms = () => [room({ lastProgressAt: now })]
  reconciler.audit()
  assert.equal(reconciler.reported.size, 0)
})

test('the reconciler only looks at live studio rooms', () => {
  const now = 10 * 60_000
  const chat = { ...room({ id: 'room-2' }), roomType: 'chat' }
  const idle = room({ id: 'room-3', state: 'paused' })
  const store = storeOf([chat, idle])
  assert.deepEqual(createReconciler({ store, now: () => now, probe: () => 'ok' }).audit(), [])
  assert.equal(store.events.length, 0)
})
