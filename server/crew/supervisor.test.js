import assert from 'node:assert/strict'
import test from 'node:test'
import { createSupervisor, heartbeatAlive, SUPERVISOR_WINDOW_MS } from './supervisor.js'

const heartbeat = (over = {}) => ({
  startedAt: 0,
  lastOutputAt: 0,
  modelRequestOpen: false,
  toolRunning: false,
  remainingMs: 60_000,
  ...over,
})

test('heartbeatAlive is the one liveness rule', () => {
  const at = 10_000
  assert.equal(heartbeatAlive(heartbeat({ modelRequestOpen: true }), at, 1_000), true)
  assert.equal(heartbeatAlive(heartbeat({ toolRunning: true }), at, 1_000), true)
  assert.equal(heartbeatAlive(heartbeat({ lastOutputAt: 9_500 }), at, 1_000), true)
  assert.equal(heartbeatAlive(heartbeat({ lastOutputAt: 8_000 }), at, 1_000), false)
  assert.equal(heartbeatAlive(heartbeat({ queue: 3 }), at, 1_000), false, 'a queued message is not liveness')
  assert.equal(heartbeatAlive(heartbeat({ remainingMs: 0 }), at, 1_000), false)
})

test('a model request in flight, a running tool or fresh output is alive', () => {
  let clock = 10_000
  const facts = []
  const supervisor = createSupervisor({ now: () => clock, windowMs: 1_000, onFact: fact => facts.push(fact) })
  for (const [index, over] of [
    { modelRequestOpen: true },
    { toolRunning: true },
    { lastOutputAt: 9_500 },
  ].entries()) {
    supervisor.observe(`room-${index}`, { turnId: `turn-${index}`, heartbeat: heartbeat(over) })
  }
  supervisor.sweep()
  assert.deepEqual(facts, [])
})

test('no heartbeat for one window nudges, another window pauses', () => {
  let clock = 10_000
  const facts = []
  const supervisor = createSupervisor({ now: () => clock, windowMs: SUPERVISOR_WINDOW_MS, onFact: fact => facts.push(fact) })
  supervisor.observe('room-1', { turnId: 'turn-1', heartbeat: heartbeat() })

  clock += SUPERVISOR_WINDOW_MS
  supervisor.sweep()
  assert.deepEqual(facts.map(fact => fact.kind), ['nudge'])

  clock += SUPERVISOR_WINDOW_MS
  supervisor.sweep()
  assert.deepEqual(facts.map(fact => fact.kind), ['nudge', 'pause'])
  assert.equal(facts[1].roomId, 'room-1')
  assert.equal(facts[1].turnId, 'turn-1')
})

test('a heartbeat that is still alive resets the nudge', () => {
  let clock = 10_000
  const facts = []
  const supervisor = createSupervisor({ now: () => clock, windowMs: 1_000, onFact: fact => facts.push(fact) })
  supervisor.observe('room-1', { turnId: 'turn-1', heartbeat: heartbeat() })
  clock += 1_000
  supervisor.sweep()
  assert.deepEqual(facts.map(fact => fact.kind), ['nudge'])

  supervisor.observe('room-1', { turnId: 'turn-1', heartbeat: heartbeat({ modelRequestOpen: true }) })
  clock += 500
  supervisor.sweep()
  assert.deepEqual(facts.map(fact => fact.kind), ['nudge'], 'alive heartbeat clears the pending nudge')
})

test('the budget fuse is a separate fact, not a liveness judgment', () => {
  let clock = 10_000
  const facts = []
  const supervisor = createSupervisor({ now: () => clock, windowMs: 1_000, onFact: fact => facts.push(fact) })
  supervisor.observe('room-1', { turnId: 'turn-1', heartbeat: heartbeat({ remainingMs: 0 }) })
  supervisor.sweep()
  assert.deepEqual(facts.map(fact => fact.kind), ['expired'])
})

test('a thinking-only turn is alive while its heartbeat reports a model request', () => {
  // 只有思考、没有工具、没有输出：心跳说模型请求在飞，就不该催、不该停。
  let clock = 10_000
  const facts = []
  const supervisor = createSupervisor({ now: () => clock, windowMs: 1_000, onFact: fact => facts.push(fact) })
  supervisor.observe('room-1', {
    turnId: 'turn-1',
    heartbeat: heartbeat({ modelRequestOpen: true, lastOutputAt: 0, startedAt: clock }),
  })
  clock += 5_000
  supervisor.sweep()
  assert.deepEqual(facts, [])
})

test('a dispatch with no turn becomes one fact after a window', () => {
  let clock = 10_000
  const facts = []
  const supervisor = createSupervisor({ now: () => clock, windowMs: 1_000, onFact: fact => facts.push(fact) })
  supervisor.expectDispatch({ roomId: 'room-1', memberId: 'worker', assignmentId: 'a-1' })
  assert.equal(supervisor.pendingExpectations(), 1)

  clock += 999
  supervisor.sweep()
  assert.deepEqual(facts, [])

  clock += 1
  supervisor.sweep()
  assert.equal(facts.length, 1)
  assert.equal(facts[0].kind, 'dispatch-missing')
  assert.equal(facts[0].roomId, 'room-1')
  assert.equal(facts[0].memberId, 'worker')
  assert.equal(facts[0].assignmentId, 'a-1')

  clock += 5_000
  supervisor.sweep()
  assert.equal(facts.length, 1, 'one dispatch is reported once')
})

test('a turn that starts after the dispatch settles the expectation', () => {
  let clock = 10_000
  const facts = []
  const supervisor = createSupervisor({ now: () => clock, windowMs: 1_000, onFact: fact => facts.push(fact) })
  supervisor.expectDispatch({ roomId: 'room-1', memberId: 'worker', assignmentId: 'a-1' })
  clock += 500
  supervisor.observe('room-1', {
    turnId: 'turn-1',
    memberId: 'worker',
    heartbeat: heartbeat({ startedAt: 10_400 }),
  })
  assert.equal(supervisor.pendingExpectations(), 0)
  clock += 2_000
  supervisor.sweep()
  assert.equal(facts.some(fact => fact.kind === 'dispatch-missing'), false)
})

test('a heartbeat from a turn that started before the dispatch does not settle it', () => {
  let clock = 10_000
  const supervisor = createSupervisor({ now: () => clock, windowMs: 1_000 })
  supervisor.expectDispatch({ roomId: 'room-1', memberId: 'worker', assignmentId: 'a-1', sentAt: 10_000 })
  supervisor.observe('room-1', {
    turnId: 'old-turn',
    memberId: 'worker',
    heartbeat: heartbeat({ startedAt: 1_000 }),
  })
  assert.equal(supervisor.pendingExpectations(), 1)
})

test('chat expectations clear on any chat heartbeat, or surface as dispatch-missing', () => {
  let clock = 10_000
  const facts = []
  const supervisor = createSupervisor({ now: () => clock, windowMs: 1_000, onFact: fact => facts.push(fact) })
  supervisor.expectDispatch({ roomId: 'room-1', memberId: 'host', kind: 'chat' })
  supervisor.observe('room-1', {
    turnId: 'turn-1',
    chat: true,
    heartbeat: heartbeat({ startedAt: 9_000 }),
  })
  assert.equal(supervisor.pendingExpectations(), 0)
  assert.deepEqual(facts, [])

  supervisor.expectDispatch({ roomId: 'room-1', memberId: 'worker', kind: 'chat' })
  clock += 1_000
  supervisor.sweep()
  const missing = facts.filter(fact => fact.kind === 'dispatch-missing')
  assert.equal(missing.length, 1)
  assert.equal(missing[0].memberId, 'worker')
})

test('a chat heartbeat never settles a member expectation', () => {
  const supervisor = createSupervisor({ windowMs: 1_000 })
  supervisor.expectDispatch({ roomId: 'room-1', memberId: 'worker' })
  supervisor.observe('room-1', { turnId: 'turn-1', chat: true, heartbeat: heartbeat() })
  assert.equal(supervisor.pendingExpectations(), 1)

  // 成员线程的心跳带身份，才按成员销账。
  supervisor.observe('room-1', { turnId: 'turn-2', memberId: 'worker', heartbeat: heartbeat() })
  assert.equal(supervisor.pendingExpectations(), 0)
})

test('a completed turn settles its expectation without a heartbeat', () => {
  const supervisor = createSupervisor({ windowMs: 1_000 })
  supervisor.expectDispatch({ roomId: 'room-1', memberId: 'worker' })
  supervisor.settle({ roomId: 'room-1', memberId: 'worker', startedAt: Date.now() })
  assert.equal(supervisor.pendingExpectations(), 0)
})

test('a replayed historical turn does not settle a fresh dispatch', () => {
  // 成员同步会重放整段历史；旧回合不能替刚派出的活销账，否则“派工没有回合”永远等不到。
  const supervisor = createSupervisor({ windowMs: 1_000 })
  supervisor.expectDispatch({ roomId: 'room-1', memberId: 'worker', sentAt: Date.now() })
  supervisor.settle({ roomId: 'room-1', memberId: 'worker', startedAt: Date.now() - 60_000 })
  assert.equal(supervisor.pendingExpectations(), 1)
  supervisor.settle({ roomId: 'room-1', memberId: 'worker', startedAt: Date.now() })
  assert.equal(supervisor.pendingExpectations(), 0)
})

test('forgetting a room drops its expectations too', () => {
  const supervisor = createSupervisor({ windowMs: 1_000 })
  supervisor.expectDispatch({ roomId: 'room-1', memberId: 'worker' })
  supervisor.expectDispatch({ roomId: 'room-2', memberId: 'worker' })
  supervisor.forget('room-1')
  assert.equal(supervisor.pendingExpectations(), 1)
})

test('forgetting a room drops its run facts', () => {
  const supervisor = createSupervisor({ windowMs: 1_000 })
  supervisor.observe('room-1', { turnId: 'turn-1', heartbeat: heartbeat() })
  supervisor.observe('room-2', { turnId: 'turn-2', heartbeat: heartbeat() })
  assert.equal(supervisor.size(), 2)
  supervisor.forget('room-1')
  assert.equal(supervisor.size(), 1)
})
