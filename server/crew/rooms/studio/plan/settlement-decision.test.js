import assert from 'node:assert/strict'
import test from 'node:test'
import { decideSettlement } from './settlement-decision.js'

const round = overrides => ({
  total: 1,
  required: 1,
  passed: 0,
  rejects: 0,
  ...overrides,
})

const room = overrides => ({
  stages: [
    { title: '实现', kind: 'deliverable', state: 'active' },
    { title: '收尾', kind: 'decision', state: 'pending' },
  ],
  autoDeliver: false,
  ...overrides,
})

test('one waiting verifier keeps the review open', () => {
  const decision = decideSettlement({ round: round(), waiting: [{ verifier: 'v1' }], room: room(), stage: 0 })
  assert.equal(decision.settled, false)
  assert.equal(decision.reachedQuorum, false)
})

test('a quorum of passes settles and may auto-deliver only when no later work stage exists', () => {
  const decision = decideSettlement({ round: round({ passed: 1 }), waiting: [], room: room(), stage: 0 })
  assert.equal(decision.settled, true)
  assert.equal(decision.reachedQuorum, true)
  assert.equal(decision.later, true)
  assert.equal(decision.autoDeliver, false)

  const final = decideSettlement({
    round: round({ passed: 1 }),
    waiting: [],
    room: room({ stages: [{ title: '实现', kind: 'deliverable', state: 'active' }], autoDeliver: true }),
    stage: 0,
  })
  assert.equal(final.later, false)
  assert.equal(final.autoDeliver, true)
})

test('an impossible quorum settles as rejected', () => {
  const decision = decideSettlement({
    round: round({ total: 2, required: 2, passed: 0, rejects: 1 }),
    waiting: [],
    room: room(),
    stage: 0,
  })
  assert.equal(decision.settled, true)
  assert.equal(decision.impossible, true)
  assert.equal(decision.reachedQuorum, false)
})
