import assert from 'node:assert/strict'
import test from 'node:test'
import { createRoundActions } from './round.js'

const room = () => ({
  id: 'room-1',
  kind: 'room',
  roomType: 'studio',
  state: 'active',
  approval: 'human',
  workRound: {
    id: 'round-1',
    status: 'active',
    contractApproval: 'pending',
    planRevision: 1,
    plan: {
      contract: {
        revision: 2,
        hash: 'sha256:contract',
        parentHash: 'sha256:prev',
        outcomes: [{ id: 'c1', statement: '保留 CJK', observable: '㐀 → 㐀' }],
        changes: [{ op: 'change', clauseId: 'c1', fields: ['statement'] }],
      },
    },
    stages: [],
  },
  stages: [
    { title: '目标对齐', kind: 'decision', spine: true, state: 'passed' },
    { title: '实现', kind: 'deliverable', state: 'active' },
  ],
})

const setup = () => {
  let current = room()
  const facts = []
  const started = []
  const emitted = []
  const store = {
    appendFacts: args => {
      if (Array.isArray(args.facts)) facts.push(...args.facts)
      return { facts: args.facts ?? [], effects: args.effects ?? [] }
    },
    appendMessage: () => {},
    failWork: () => {},
    updateRound: (_roomId, mutate) => {
      const value = current.workRound
      const change = mutate(value)
      if (change === null) return null
      current = { ...current, workRound: value }
      return current
    },
  }
  const actions = createRoundActions({
    store,
    live: { startStage: async (value, index) => { started.push(index) } },
    emit: (type, value) => emitted.push({ type, value }),
    readRoom: () => current,
    updateRound: (_roomId, mutate) => {
      const value = current.workRound
      const change = mutate(value)
      if (change === null) return null
      current = { ...current, workRound: value }
      return current
    },
    readMessages: () => [],
    appendMessage: () => {},
    roomFiles: {},
    messageHandlers: {},
  })
  return { actions, facts, started, emitted, get room() { return current } }
}

test('a person approves the contract and the first work stage starts', async () => {
  const ctx = setup()
  const result = await ctx.actions['approve-contract']({
    roomId: 'room-1',
    room: ctx.room,
    readBody: async () => ({ revision: 2 }),
  })
  assert.equal(result.ok, true)
  assert.equal(ctx.room.workRound.contractApproval, 'approved')
  assert.equal(ctx.facts.length, 1)
  assert.equal(ctx.facts[0].type, 'contract.approved')
  assert.equal(ctx.facts[0].payload.approvedBy, 'you')
  assert.equal(ctx.facts[0].payload.revision, 2)
  assert.deepEqual(ctx.started, [1])
})

test('approving a stale contract version is refused', async () => {
  const ctx = setup()
  const result = await ctx.actions['approve-contract']({
    roomId: 'room-1',
    room: ctx.room,
    readBody: async () => ({ revision: 1 }),
  })
  assert.equal(result.ok, false)
  assert.match(result.error, /版本对不上/)
  assert.equal(ctx.room.workRound.contractApproval, 'pending')
  assert.deepEqual(ctx.started, [])
})

test('a room that does not need human approval cannot be approved', async () => {
  const ctx = setup()
  ctx.room.approval = 'auto'
  const result = await ctx.actions['approve-contract']({
    roomId: 'room-1',
    room: ctx.room,
    readBody: async () => ({ revision: 2 }),
  })
  assert.equal(result.ok, false)
  assert.match(result.error, /不需要人批准/)
})
