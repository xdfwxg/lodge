import assert from 'node:assert/strict'
import test from 'node:test'
import { createReconciler } from './reconcile.js'

const room = ({
  id = 'room-1',
  state = 'active',
  worktrees = {},
  members = [{ id: 'worker', name: '执行官', role: 'worker', roleKind: 'executor' }],
} = {}) => ({
  id,
  roomType: 'studio',
  state,
  sourceRepo: '/repo',
  stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
  approvals: [],
  members,
  worktrees,
})

const storeOf = rooms => {
  const events = []
  const texts = []
  return {
    readRooms: () => rooms,
    appendEvent: (roomId, type, payload) => { events.push({ roomId, type, payload }) },
    appendMessage: (roomId, message) => { texts.push({ roomId, ...message }) },
    events,
    texts,
  }
}

test('a broken verifier copy is rebuilt; a broken worker copy is only reported', () => {
  const members = [
    { id: 'worker', name: '执行官', role: 'worker', roleKind: 'executor' },
    { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier' },
  ]
  const store = storeOf([room({ members, worktrees: { worker: '/w', verifier: '/v' } })])
  const repaired = []
  const found = createReconciler({
    store,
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

test('one episode is reported once; a healthy room clears it', () => {
  const rooms = [room({ worktrees: { worker: '/w' } })]
  const store = storeOf(rooms)
  const reconciler = createReconciler({ store, probe: () => 'missing' })
  reconciler.audit()
  reconciler.audit()
  assert.equal(store.texts.length, 1)
  store.readRooms = () => [room()]
  reconciler.audit()
  assert.equal(reconciler.reported.size, 0)
})

test('the reconciler only looks at live studio rooms', () => {
  const chat = { ...room({ id: 'room-2' }), roomType: 'chat', worktrees: { worker: '/w' } }
  const idle = room({ id: 'room-3', state: 'paused', worktrees: { worker: '/w' } })
  const store = storeOf([chat, idle])
  assert.deepEqual(createReconciler({ store, probe: () => 'missing' }).audit(), [])
  assert.equal(store.events.length, 0)
})
