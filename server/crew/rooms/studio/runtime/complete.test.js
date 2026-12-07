import assert from 'node:assert/strict'
import test from 'node:test'
import { createRoomCompleter } from './complete.js'

const setup = ({ plan = null, stage = {}, obligations = [] } = {}) => {
  const messages = []
  const assignments = []
  const finishCalls = []
  let wrote = false
  const stages = [{ title: '实现', kind: 'deliverable', state: 'passed', ...stage }]
  let room = {
    id: 'room-1',
    goal: '交付一个结果',
    demo: false,
    stages,
    ...(plan === null ? {} : { plan }),
    workRound: {
      id: 'round-1',
      goal: '交付一个结果',
      status: 'active',
      stages: stages.map(item => ({ ...item, activatedAt: 100 })),
      obligations,
    },
  }
  const store = {
    readMessages: () => messages,
    readAssignments: () => assignments,
    appendMessage: (_roomId, message) => {
      const stored = { id: `m${messages.length + 1}`, ...message }
      messages.push(stored)
      return stored
    },
    appendEvent: () => {},
    updateRound: (_roomId, mutate) => {
      const change = mutate(room)
      if (change === null || change === undefined || change === false) return null
      return room
    },
    readAssignment: id => assignments.find(item => item.id === id) ?? null,
    updateAssignment: (id, mutate) => {
      const assignment = assignments.find(item => item.id === id)
      if (assignment === undefined) return null
      const change = mutate(assignment)
      if (change === null || change === undefined || change === false) return null
      Object.assign(assignment, change === true ? {} : change)
      return assignment
    },
    finishWorkRound: ({ status, patch = {}, message = null, facts = [] }) => {
      finishCalls.push({ status, patch, message, facts })
      room = { ...room, ...patch, workRound: { ...room.workRound, status } }
      const stored = message === null
        ? null
        : { id: `m${messages.length + 1}`, ...message, workRoundId: room.workRound.id }
      if (stored !== null) messages.push(stored)
      return { round: room.workRound, room, message: stored }
    },
  }
  const completeRoom = createRoomCompleter({
    store,
    emit: () => {},
    roomFiles: { writeConclusion: () => { wrote = true } },
    workspace: { provider: () => ({ capabilities: () => ({ commit: false, vcs: 'none' }) }) },
  }).completeRoom
  return {
    assignments,
    finishCalls,
    messages,
    completeRoom,
    room: () => room,
    wrote: () => wrote,
  }
}

test('a blocked handoff keeps the delivery conclusion out of the room', () => {
  const ctx = setup()
  ctx.assignments.push({ id: 'as-work', reason: 'dispatch', })
  const done = ctx.completeRoom(ctx.room())
  assert.equal(done.workRound.status, 'active')
  assert.equal(ctx.messages.filter(message => message.kind === 'conclusion').length, 0)
  assert.equal(ctx.wrote(), false)
  assert.ok(ctx.messages.some(message => /还有交接没有收口/.test(message.text ?? '')))
  // 不留在“等人签收”的卡上：落成可处理的停因。
  assert.equal(ctx.room().blocked?.reason, 'completion')
  assert.match(ctx.room().blocked?.text ?? '', /还有交接没有收口/)
})

test('a summary handoff closes once and the delivery conclusion is written once', () => {
  const ctx = setup()
  ctx.assignments.push({ id: 'as-summary', reason: 'summary', })
  const first = ctx.completeRoom(ctx.room())
  assert.equal(first.workRound.status, 'completed')
  assert.equal(ctx.assignments[0].closeReason, 'passed')
  assert.equal(ctx.messages.filter(message => message.kind === 'conclusion').length, 1)
  assert.equal(ctx.wrote(), true)

  const second = ctx.completeRoom(ctx.room())
  assert.equal(second.workRound.status, 'completed')
  assert.equal(ctx.messages.filter(message => message.kind === 'conclusion').length, 1)
})

test('a contract clause without a passing verdict blocks delivery before any file is written', () => {
  const ctx = setup({
    plan: { contract: { revision: 1, outcomes: [{ id: 'c1' }] } },
    stage: { clauseIds: ['c1'] },
  })
  ctx.assignments.push({ id: 'as-summary', reason: 'summary' })
  const done = ctx.completeRoom(ctx.room())
  assert.equal(done.workRound.status, 'active')
  assert.equal(ctx.wrote(), false)
  assert.equal(ctx.finishCalls.length, 0)
  assert.equal(ctx.assignments[0].closeReason, undefined, '没交付就不收口交接')
  assert.ok(ctx.messages.some(message => /这一轮还不能交付/.test(message.text ?? '')))
})

test('completion hands obligation and delivery snapshot facts to the finish transaction', () => {
  const ctx = setup({
    plan: { contract: { revision: 1, outcomes: [{ id: 'c1' }] } },
    stage: { clauseIds: ['c1'] },
    obligations: [{ id: 'o1', kind: 'execute', state: 'open', semanticKey: 'execute:1:x', attempt: 1, ownerMemberId: 'worker' }],
  })
  ctx.messages.push({ id: 'v1', kind: 'verdict', meta: { stage: 0, pass: true } })
  const done = ctx.completeRoom(ctx.room())
  assert.equal(done.workRound.status, 'completed')
  assert.equal(ctx.finishCalls.length, 1)
  const facts = ctx.finishCalls[0].facts
  assert.ok(facts.some(fact => fact.type === 'obligation.completed' && fact.payload.obligationId === 'o1'))
  const snapshot = facts.find(fact => fact.type === 'delivery.snapshot')
  assert.equal(snapshot.payload.contractRevision, 1)
  assert.equal(snapshot.idempotencyKey, 'delivery:round-1:e0')
})
