import assert from 'node:assert/strict'
import test from 'node:test'
import { settleFastPath } from './policies/fast-path.js'
import { settleMachineGate } from './policies/machine-gate.js'
import { settleRedCheck } from './policies/red-check.js'
import { settlePlatformVerdict } from './platform-settle.js'

const fakeStore = () => {
  const messages = []
  const events = []
  return {
    messages,
    events,
    appendMessage: (roomId, message) => {
      const stored = { id: `m${messages.length + 1}`, ...message }
      messages.push(stored)
      return stored
    },
    appendEvent: (roomId, type, payload) => events.push({ type, payload }),
  }
}

const evidence = { id: 'ev-1', meta: { changedFiles: [], diff: '' } }

test('a red platform check becomes a one-vote rejection', () => {
  const store = fakeStore()
  const acceptance = [{ id: 'c1', command: 'node check.mjs', status: 'failed', exit: 1, output: 'boom' }]
  const settlement = settleRedCheck({
    store,
    roomId: 'room-1',
    stageIndex: 0,
    evidence,
    acceptance,
    acceptanceOutcome: { red: [{ id: 'c1' }] },
  })
  assert.equal(settlement.settled, true)
  assert.equal(settlement.pass, false)
  assert.equal(settlement.judgment.decision, 'reject')
  assert.equal(settlement.judgment.platformRejected, 'acceptance')
  assert.match(settlement.judgment.reason, /node check\.mjs/)
  assert.equal(store.messages[0].kind, 'verdict')
  assert.equal(store.messages[0].meta.platform, true)
  assert.equal(store.events[0].type, 'review.short_circuit')
  assert.equal(store.events[0].payload.reason, 'red-check')
})

test('an unverified machine requirement rejects before any verifier is called', () => {
  const store = fakeStore()
  const settlement = settleMachineGate({
    store,
    roomId: 'room-1',
    stageIndex: 1,
    evidence,
    acceptance: [],
    machineBlocked: [
      { state: 'rejected', clauseId: 'c1', label: '检查一', evidenceRefs: [] },
      { state: 'open', clauseId: 'c2', label: '检查二', evidenceRefs: ['ev'] },
      { state: 'open', clauseId: 'c3', label: '检查三', evidenceRefs: [] },
    ],
  })
  assert.equal(settlement.settled, true)
  assert.equal(settlement.pass, false)
  assert.match(settlement.judgment.reason, /检查一/)
  assert.match(settlement.judgment.reason, /没绑住改动/)
  assert.match(settlement.judgment.reason, /还没有机器检查/)
  assert.equal(store.events[0].payload.reason, 'machine-gate')
  assert.deepEqual(store.events[0].payload.rejected, ['c1'])
  assert.deepEqual(store.events[0].payload.missing, ['c3'])
})

test('a machine-only step settles as a platform pass', () => {
  const store = fakeStore()
  const settlement = settleFastPath({
    store,
    roomId: 'room-1',
    stageIndex: 0,
    evidence,
    acceptance: [{ id: 'c1' }],
  })
  assert.equal(settlement.settled, true)
  assert.equal(settlement.pass, true)
  assert.equal(settlement.judgment.fastPath, true)
  assert.equal(store.events[0].type, 'review.fast_path')
  assert.match(store.messages[1].text, /不用再起一轮验收/)
})

test('the platform vote maps pass to one vote and keeps one settlement path', () => {
  let begun = null
  let settled = null
  const session = { begin: round => { begun = round } }
  const result = settlePlatformVerdict({
    store: {},
    roomId: 'room-1',
    session,
    room: {},
    stageIndex: 2,
    evidenceId: 'ev-1',
    acceptance: [],
    judgment: { decision: 'reject' },
    verdictMessage: { id: 'v1' },
    pass: false,
    advanceStage: null,
    handoffTrigger: null,
    emit: null,
    settle: args => {
      settled = args
      return 'settled'
    },
  })
  assert.equal(result, 'settled')
  assert.equal(begun.total, 1)
  assert.equal(begun.required, 1)
  assert.equal(begun.passed, 0)
  assert.equal(begun.rejects, 1)
  assert.equal(settled.pending.verifier, 'system')
  assert.equal(settled.name, '平台')
  assert.equal(settled.pass, false)
  assert.equal(settled.advanceStage, null)

  const advanceStage = async () => null
  settlePlatformVerdict({
    store: {},
    roomId: 'room-1',
    session,
    room: {},
    stageIndex: 2,
    evidenceId: 'ev-1',
    acceptance: [],
    judgment: { decision: 'pass' },
    verdictMessage: { id: 'v2' },
    pass: true,
    advanceStage,
    handoffTrigger: null,
    emit: null,
    settle: args => {
      settled = args
      return 'settled'
    },
  })
  assert.equal(begun.passed, 1)
  assert.equal(begun.rejects, 0)
  assert.equal(settled.advanceStage, advanceStage)
})
