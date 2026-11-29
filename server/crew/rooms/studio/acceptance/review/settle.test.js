import assert from 'node:assert/strict'
import test from 'node:test'
import { fakeStore, makeRoom } from '../../runtime/live-turn-fixtures.test.js'
import { settleReview } from './settle.js'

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

const settle = ({ room: current, judgment, acceptance }) => {
  const store = fakeStore(current)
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
