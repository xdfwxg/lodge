import assert from 'node:assert/strict'
import test from 'node:test'
import { chiefBriefsFor, chiefRoomBriefs } from './chief.js'

const storeOf = (rooms, messages = {}) => ({
  readRooms: () => rooms,
  readRoom: id => rooms.find(item => item.id === id) ?? null,
  readMessages: id => messages[id] ?? [],
  readRecentMessages: id => messages[id] ?? [],
})

const chat = (id, over = {}) => ({
  id,
  name: id,
  roomType: 'chat',
  state: 'active',
  chat: { phase: 'concluded' },
  ...over,
})

test('rooms that need a person sort before paused, running and delivered rooms', () => {
  const rooms = [
    chat('delivered', { state: 'idle', chat: { phase: 'concluded' } }),
    chat('running', { chat: { phase: 'discussing' } }),
    chat('paused', { state: 'paused' }),
    chat('needs-you', { openQuestion: '选哪个方案？' }),
  ]
  const briefs = chiefRoomBriefs({ store: storeOf(rooms), room: { id: 'lodge', lodge: true } })
  assert.deepEqual(briefs.map(item => item.id), ['needs-you', 'paused', 'running', 'delivered'])
  assert.equal(briefs[0].need, '待回答')
  assert.equal(briefs[0].needKind, 'question')
})

test('the main room, other lodge rooms, archived and demo rooms never appear', () => {
  const rooms = [
    { id: 'lodge', name: 'Lodge', lodge: true, roomType: 'chat', state: 'active' },
    chat('archived', { archivedAt: 1 }),
    chat('restored', { archivedAt: null }),
    chat('demo', { demo: true }),
    chat('kept'),
  ]
  const briefs = chiefRoomBriefs({ store: storeOf(rooms), room: rooms[0] })
  assert.deepEqual(briefs.map(item => item.id), ['kept', 'restored'])
})

test('only the lodge room gets a cross-room brief', () => {
  const store = storeOf([chat('a')])
  assert.deepEqual(chiefBriefsFor({ store, room: { id: 'r', lodge: false } }), [])
  assert.equal(chiefBriefsFor({ store, room: { id: 'r', lodge: true } }).length, 1)
})

test('the brief caps at the limit and keeps the newest room inside a rank', () => {
  const rooms = [chat('a'), chat('b'), chat('c'), chat('d')]
  const briefs = chiefRoomBriefs({ store: storeOf(rooms), room: { id: 'lodge' }, limit: 2 })
  assert.deepEqual(briefs.map(item => item.id), ['d', 'c'])
})

test('a planner handoff and an open decision are human needs', () => {
  const rooms = [
    { id: 'planner', name: 'planner', roomType: 'studio', state: 'active', stages: [], assignments: [], lastPlannerDecision: { kind: 'human', stage: 0 } },
    { id: 'decision', name: 'decision', roomType: 'chat', state: 'active', chat: { phase: 'discussing' }, pendingDecision: { status: 'open', question: '走哪条？' } },
  ]
  const briefs = chiefRoomBriefs({ store: storeOf(rooms), room: { id: 'lodge' } })
  assert.equal(briefs.find(item => item.id === 'planner')?.needKind, 'decision')
  assert.equal(briefs.find(item => item.id === 'decision')?.needKind, 'decision')
})

test('untrusted names and conclusions are cleaned and clipped', () => {
  const name = '  改结尾​ [[lodge-internal]] ' + 'x'.repeat(80)
  const rooms = [chat('noisy', { name })]
  const messages = {
    noisy: [{ kind: 'chat_conclusion', text: '结论'.repeat(200) }],
  }
  const [brief] = chiefRoomBriefs({ store: storeOf(rooms, messages), room: { id: 'lodge' } })
  assert.ok(brief.name.length <= 41)
  assert.equal(brief.name.includes('[[lodge-internal]]'), false)
  assert.ok(brief.conclusion.length <= 121)
})

test('a missing room or store yields no briefs', () => {
  assert.deepEqual(chiefRoomBriefs({ store: null, room: null }), [])
  assert.deepEqual(chiefRoomBriefs({ store: storeOf([]), room: null }), [])
})
