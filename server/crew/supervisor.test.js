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

test('forgetting a room drops its run facts', () => {
  const supervisor = createSupervisor({ windowMs: 1_000 })
  supervisor.observe('room-1', { turnId: 'turn-1', heartbeat: heartbeat() })
  supervisor.observe('room-2', { turnId: 'turn-2', heartbeat: heartbeat() })
  assert.equal(supervisor.size(), 2)
  supervisor.forget('room-1')
  assert.equal(supervisor.size(), 1)
})
