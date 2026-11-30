import assert from 'node:assert/strict'
import test from 'node:test'
import { fakeStore, makeRoom } from '../../runtime/live-turn-fixtures.test.js'
import { checkFingerprintOf, settleReview } from './settle.js'

const room = overrides => makeRoom({
  verifiers: ['verifier'],
  leadMemberId: 'planner',
  members: [
    { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', name: 'Planner' } },
    { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', name: 'Exec' } },
    { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', name: 'Verifier' } },
  ],
  ...overrides,
})

const sessionOf = round => ({
  current: () => round,
  waiting: () => [],
  clearTimers: () => {},
  end: () => {},
})

const settle = ({ room: current, judgment, acceptance, store: existing = null }) => {
  const store = existing ?? fakeStore(current)
  const calls = []
  const round = { passed: 0, rejects: 1, required: 1, total: 1, requests: new Map(), evidenceId: 'e1' }
  settleReview({
    store,
    roomId: 'room-1',
    session: sessionOf(round),
    room: current,
    pending: { stage: 0, verifier: 'verifier', evidenceId: 'e1', acceptance },
    judgment,
    gate: null,
    turn: { reply: '' },
    name: '验收员',
    pass: false,
    verdictMessage: { id: 'v1' },
    reviewAssignment: undefined,
    advanceStage: null,
    handoffTrigger: async args => {
      calls.push(args)
      return null
    },
  })
  return { store, calls }
}

test('green checks with a failed contract example go to the planner, not back to the executor', () => {
  // 检查全绿、契约例子没对上：两份证明打架，平台不判谁错，交给契约的主人。
  const { store, calls } = settle({
    room: room(),
    judgment: { decision: 'reject', reason: '契约例子没对上', platformRejected: 'example' },
    acceptance: [{ id: 'c6', command: 'npm test', status: 'passed', exampleProbe: { status: 'mismatched', expect: '退出码 0', actual: '…' } }],
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].to, 'planner')
  assert.equal(calls[0].reason, 'decision')
  assert.match(calls[0].prompt, /没对上/)
  assert.match(calls[0].prompt, /lodge_gate_amend_acceptance/)
  assert.match(calls[0].prompt, /lodge_gate_submit_decision/)
  // 执行官不该拿到重做，账上也不该落一笔返工。
  assert.equal(store.messages.some(message => message.kind === 'rework'), false)
  assert.ok(store.events.some(event => event.type === 'review.example_routed'))
})

test('the same check failing the same way twice goes to the person, not a third rework', () => {
  // 真房：执行官编了一条根本不存在的命令（node -n -e 1）当检查，退一次改不对就会再退一次；
  // 同样的命令、同样的输出，再退一轮也不会变——这一步交给人。
  const current = room()
  const store = fakeStore(current)
  const acceptance = [{ id: 'c1', command: 'node -n -e 1', status: 'failed', exit: 9, output: 'node: bad option: -n' }]
  const judgment = { decision: 'reject', reason: '检查跑红', platformRejected: 'acceptance' }
  assert.match(checkFingerprintOf(acceptance), /^[0-9a-f]{16}$/)

  settle({ room: current, judgment, acceptance, store })
  assert.equal(store.messages.filter(message => message.kind === 'rework').length, 1)

  const calls = []
  settleReview({
    store,
    roomId: 'room-1',
    session: sessionOf({ passed: 0, rejects: 1, required: 1, total: 1, requests: new Map(), evidenceId: 'e1' }),
    room: current,
    pending: { stage: 0, verifier: 'verifier', evidenceId: 'e1', acceptance },
    judgment,
    gate: null,
    turn: { reply: '' },
    name: '验收员',
    pass: false,
    verdictMessage: { id: 'v2' },
    reviewAssignment: undefined,
    advanceStage: null,
    handoffTrigger: async args => { calls.push(args); return null },
  })
  // 第二笔返工不再落；房间里多一句“同一条检查两次”，并且这一步以 check-stuck 停住等人。
  assert.equal(store.messages.filter(message => message.kind === 'rework').length, 1)
  assert.ok(store.messages.some(message => message.meta?.kind === 'check_stuck'))
  assert.ok(store.events.some(event => event.type === 'review.check_stuck'))
  assert.equal(calls.length, 0, '不再派给执行官')
  assert.equal(current.blocked?.reason, 'check-stuck')
})

// 完成关：让房间完成的那一票，如果这一轮没有一位有实测记录的验收员，
// 平台不自动收口，把结果停下来等人看过。
const settlePass = ({ room: current, advisory = false }) => {
  const store = fakeStore(current)
  store.messages.push({ id: 'e1', seq: 1, kind: 'evidence', meta: { stage: 0, kind: 'result', proof: { status: 'verified', exit: 0, weak: false } } })
  store.messages.push({
    id: 'v1',
    seq: 2,
    kind: 'verdict',
    authorId: 'verifier',
    meta: { stage: 0, pass: true, evidenceId: 'e1', ...(advisory ? { advisory: true } : {}) },
  })
  const calls = []
  settleReview({
    store,
    roomId: 'room-1',
    session: sessionOf({ passed: 1, rejects: 0, required: 1, total: 1, requests: new Map(), evidenceId: 'e1' }),
    room: current,
    pending: { stage: 0, verifier: 'verifier', evidenceId: 'e1' },
    judgment: { decision: 'pass', reason: 'ok' },
    gate: null,
    turn: { reply: '' },
    name: '验收员',
    pass: true,
    verdictMessage: { id: 'v1' },
    reviewAssignment: undefined,
    advanceStage: async () => { calls.push('advance'); return { ok: true } },
    handoffTrigger: async () => null,
    emit: (type, value) => calls.push(['emit', type, value]),
  })
  return { store, calls }
}

test('the last vote with no qualified verifier waits for the person instead of completing', () => {
  const { store, calls } = settlePass({ room: room(), advisory: true })
  assert.equal(calls.includes('advance'), false)
  assert.equal(store.current.pendingSignoff?.stage, 0)
  assert.ok(calls.some(item => Array.isArray(item) && item[0] === 'emit'))
})

test('a qualified verifier still completes the last step without asking', () => {
  const { store, calls } = settlePass({ room: room(), advisory: false })
  assert.equal(calls.includes('advance'), true)
  assert.equal(store.current.pendingSignoff, undefined)
})

test('an intermediate advisory pass still advances without asking', () => {
  const current = room({
    stages: [
      { title: 'impl', kind: 'deliverable', state: 'active', deliverable: 'a' },
      { title: 'next', kind: 'deliverable', state: 'pending', deliverable: 'b' },
    ],
  })
  const { store, calls } = settlePass({ room: current, advisory: true })
  assert.equal(calls.includes('advance'), true)
  assert.equal(store.current.pendingSignoff, undefined)
})

test('a high-risk closing vote does not wait for the bodies to differ', () => {
  // 独立与否是交付卡上的事实；收尾只看这一票有没有实测记录。
  const { store, calls } = settlePass({ room: room({ highRisk: true, independence: 'none' }), advisory: false })
  assert.equal(calls.includes('advance'), true)
  assert.equal(store.current.pendingSignoff, undefined)
})

test('an all-advisory closing vote waits for the person, high risk or not', () => {
  const { store, calls } = settlePass({ room: room({ highRisk: true, independence: 'vendor' }), advisory: true })
  assert.equal(calls.includes('advance'), false)
  assert.equal(store.current.pendingSignoff?.reason, 'advisory')
})

