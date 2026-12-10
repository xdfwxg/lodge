import assert from 'node:assert/strict'
import test from 'node:test'
import { createCrewPorts } from '../../../crew-ports.js'
import { createLiveTurns } from './turns.js'

const ports = createCrewPorts()
import { reviewState } from '../acceptance/verifiers.js'
import { withAssignments } from '../../../testing/room.js'

const room = (over = {}) => ({
  id: 'room-1',
  roomType: 'studio',
  state: 'active',
  live: true,
  demo: false,
  goal: 'ship it',
  stages: [{ title: '实现', kind: 'deliverable', state: 'active', deliverable: 'ship it' }],
  verifiers: ['v1', 'v2'],
  members: [
      { id: 'lead', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-lead', name: '规划师' } },
      { id: 'worker', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-worker', name: '执行官' } },
      { id: 'v1', name: '验收一', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', ref: 'bot-v1', name: '验收一' } },
      { id: 'v2', name: '验收二', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', ref: 'bot-v2', name: '验收二' } },
    ],
  workers: ['worker'],
  usage: {},
  ...over,
})

const evidence = (over = {}) => ({
  id: over.id ?? 'e-1',
  kind: 'evidence',
  seq: over.seq ?? 10,
  meta: { stage: 0, kind: 'result', ...over },
})

const verdict = (authorId, pass, seq, over = {}) => ({
  id: `v-${authorId}-${seq}`,
  kind: 'verdict',
  authorId,
  seq,
  text: pass ? 'PASS\nok' : 'REJECT\nno',
  meta: { stage: 0, pass, evidenceId: 'e-1', ...over },
})

test('review state waits for every verifier, then passes only when all pass', async () => {
  const base = [evidence()]
  assert.equal(reviewState({ room: room(), messages: base, stageIndex: 0 }).state, 'pending')
  const one = reviewState({ room: room(), messages: [...base, verdict('v1', true, 11)], stageIndex: 0 })
  assert.equal(one.state, 'pending')
  assert.deepEqual(one.missing, ['v2'])
  const all = reviewState({
    room: room(),
    messages: [...base, verdict('v1', true, 11), verdict('v2', true, 12)],
    stageIndex: 0,
  })
  assert.equal(all.state, 'pass')
  assert.equal(all.received, 2)
})

test('one rejection fails the round even when the other verifier passed', async () => {
  const outcome = reviewState({
    room: room(),
    messages: [evidence(), verdict('v1', true, 11), verdict('v2', false, 12)],
    stageIndex: 0,
  })
  assert.equal(outcome.state, 'reject')
  assert.deepEqual(outcome.rejects.map(message => message.authorId), ['v2'])
})

test('a human rework invalidates the earlier evidence and PASSes', async () => {
  const rework = { id: 'r-1', kind: 'rework', authorId: 'you', seq: 13, meta: { stage: 0 } }
  const outcome = reviewState({
    room: room(),
    messages: [evidence(), verdict('v1', true, 11), verdict('v2', true, 12), rework],
    stageIndex: 0,
  })
  assert.equal(outcome.state, 'none')
})

test('verdicts from an older acceptance round do not count', async () => {
  const outcome = reviewState({
    room: room(),
    messages: [
      evidence(),
      verdict('v1', true, 11, { evidenceId: 'old-evidence' }),
      verdict('v2', true, 12, { evidenceId: 'old-evidence' }),
    ],
    stageIndex: 0,
  })
  assert.equal(outcome.state, 'pending')
  assert.deepEqual(outcome.missing, ['v1', 'v2'])
})

test('a newer result invalidates PASSes that pointed at the older one', async () => {
  const newer = evidence({ id: 'e-2', seq: 13 })
  const outcome = reviewState({
    room: room(),
    messages: [
      evidence(),
      verdict('v1', true, 11),
      verdict('v2', true, 12),
      newer,
    ],
    stageIndex: 0,
  })
  assert.equal(outcome.state, 'pending')
  assert.equal(outcome.evidence.id, 'e-2')
})

test('the review request goes to every verifier and all PASS ends the round', async () => {
  const state = room()
  const messages = [evidence()]
  const events = []
  let seq = 11
  const store = withAssignments({
    readRoom: () => state,
    readRooms: () => [],
    readMessages: () => messages,
    readEvents: () => events,
    appendMessage: (roomId, message) => {
      const stored = { ...message, id: `m-${seq}`, seq: seq++, ts: Date.now() }
      messages.push(stored)
      return stored
    },
    appendEvent: (_roomId, type, payload, { idempotencyKey = null } = {}) => {
      if (idempotencyKey !== null && events.some(event => event.idempotencyKey === idempotencyKey)) return null
      const event = { id: `ev-${events.length + 1}`, type, payload, idempotencyKey, at: Date.now() }
      events.push(event)
      return event
    },
    updateRoom: (roomId, mutate) => {
      mutate(state)
      return state
    },
  })
  store.writeAssignment({
    id: 'as-work', roomId: 'room-1', stageIndex: 0, toMemberId: 'worker', reason: 'dispatch',
    brief: {}, context: {}, })
  const sent = []
  const turns = createLiveTurns({
    store,
    engine: {},
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (member, prompt) => {
      sent.push({ member, prompt })
      return { messageId: null }
    },
    files: ports.files,
    runCommand: () => ({ status: 'passed' }),
  })
  await turns.requestReview(0)
  assert.deepEqual(sent.map(item => item.member), ['v1', 'v2'])
  const reviews = store.readAssignments('room-1').filter(item => item.reason === 'review')
  assert.ok(reviews.length > 0)
  assert.equal(reviews[0].parentAssignmentId, 'as-work')
  assert.equal(turns.busyReview(), true)

  turns.trackTool({ kind: 'activity', turnId: 't1', tool: { id: 'p1', name: 'Bash', step: { target: 'npm test' } } })
  await turns.captureTurn({ turnId: 't1', reply: 'PASS ok\n```json\n{"reason":"ok","outsideDiff":"无","coverage":[{"item":"ship it","evidence":"读了改动文件"}],"falsify":[{"command":"node --test"}]}\n```', toolCalls: 1 }, 'bot-v1')
  assert.equal(turns.busyReview(), true)
  assert.equal(messages.filter(message => message.kind === 'verdict').length, 1)

  turns.trackTool({ kind: 'activity', turnId: 't2', tool: { id: 'p2', name: 'Bash', step: { target: 'npm test' } } })
  await turns.captureTurn({ turnId: 't2', reply: 'PASS ok\n```json\n{"reason":"ok","outsideDiff":"无","coverage":[{"item":"ship it","evidence":"读了改动文件"}],"falsify":[{"command":"node --test"}]}\n```', toolCalls: 1 }, 'bot-v2')
  assert.equal(turns.busyReview(), false)
  assert.equal(messages.filter(message => message.kind === 'verdict').length, 2)
  const summary = events.find(event => (
    event.type === 'handoff.recorded' && /全部验收员通过/.test(event.payload.text ?? '')
  ))
  assert.ok(summary)
  assert.equal(summary.payload.reason, 'summary')
})

test('a rejection cancels the remaining verifier round', async () => {
  const state = room()
  const messages = [evidence()]
  const events = []
  let seq = 11
  const store = withAssignments({
    readRoom: () => state,
    readRooms: () => [],
    readMessages: () => messages,
    readEvents: () => events,
    appendMessage: (roomId, message) => {
      const stored = { ...message, id: `m-${seq}`, seq: seq++, ts: Date.now() }
      messages.push(stored)
      return stored
    },
    appendEvent: (_roomId, type, payload, { idempotencyKey = null } = {}) => {
      if (idempotencyKey !== null && events.some(event => event.idempotencyKey === idempotencyKey)) return null
      const event = { id: `ev-${events.length + 1}`, type, payload, idempotencyKey, at: Date.now() }
      events.push(event)
      return event
    },
    updateRoom: (roomId, mutate) => {
      mutate(state)
      return state
    },
  })
  const turns = createLiveTurns({
    store,
    engine: {},
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    files: ports.files,
  })
  await turns.requestReview(0)
  await turns.captureTurn({ turnId: 't1', reply: 'REJECT\nno', toolCalls: 1 }, 'bot-v1')
  assert.equal(turns.busyReview(), false)
  // 换人先落卡：不等投递回执，交接卡也已经在这一拍里。
  await new Promise(resolve => setImmediate(resolve))
  const reworkHandoff = events.find(event => (
    event.type === 'handoff.recorded' && event.payload.reason === 'rework'
  ))
  assert.match(reworkHandoff.payload.text, /@执行官 验收退回，按上面的意见重做第 1 步/)
  turns.trackTool({ kind: 'activity', turnId: 't2', tool: { id: 'p2', name: 'Bash', step: { target: 'npm test' } } })
  await turns.captureTurn({ turnId: 't2', reply: 'PASS ok\n```json\n{"reason":"ok","outsideDiff":"无","coverage":[{"item":"ship it","evidence":"读了改动文件"}],"falsify":[{"command":"node --test"}]}\n```', toolCalls: 1 }, 'bot-v2')
  assert.equal(messages.filter(message => message.kind === 'verdict').length, 1)
})

test('review reads result evidence from the ledger, not from the message list', async () => {
  const messages = [evidence(), verdict('v1', true, 11), verdict('v2', true, 12)]
  const withoutLedger = reviewState({ room: room(), messages, stageIndex: 0 })
  assert.equal(withoutLedger.state, 'pass')
  const withLedger = reviewState({ room: room(), evidence: [evidence()], messages, stageIndex: 0 })
  assert.equal(withLedger.state, 'pass')
  assert.equal(withLedger.evidence.id, 'e-1')
})
