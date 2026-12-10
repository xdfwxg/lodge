import assert from 'node:assert/strict'
import test from 'node:test'
import { factsGapsOf } from './facts-missing.js'

test('facts gaps are counted by turn kind and by the missing fact', () => {
  const events = [
    { type: 'review.passed', payload: {} },
    { type: 'turn.facts_missing', payload: { kind: 'review', stage: 0, missing: ['delivery'], owner: 'platform' } },
    { type: 'turn.facts_missing', payload: { kind: 'review', stage: 1, missing: ['delivery', 'contractRevision'], owner: 'planner' } },
    { type: 'turn.facts_missing', payload: { kind: 'dispatch', stage: 1, missing: ['goal'], owner: 'user' } },
  ]
  const gaps = factsGapsOf(events)
  assert.equal(gaps.count, 3)
  assert.deepEqual(gaps.byKind, { review: 2, dispatch: 1 })
  assert.deepEqual(gaps.byFact, { delivery: 2, contractRevision: 1, goal: 1 })
  assert.deepEqual(gaps.byOwner, { platform: 1, planner: 1, user: 1 })
  assert.deepEqual(gaps.last, { kind: 'dispatch', stage: 1, missing: ['goal'], owner: 'user' })
  assert.equal(gaps.total, 3)
})

test('facts gaps can be read for one round without losing the room total', () => {
  const events = [
    { type: 'turn.facts_missing', roundId: 'round-1', payload: { kind: 'review', stage: 0, missing: ['delivery'] } },
    { type: 'turn.facts_missing', roundId: 'round-2', payload: { kind: 'dispatch', stage: 0, missing: ['goal'] } },
    { type: 'turn.facts_missing', roundId: 'round-2', payload: { kind: 'dispatch', stage: 1, missing: ['goal'] } },
  ]
  const current = factsGapsOf(events, { roundId: 'round-2' })
  assert.equal(current.count, 2)
  assert.deepEqual(current.byKind, { dispatch: 2 })
  assert.equal(current.total, 3)
  // 不传轮次时仍是全房间视角。
  assert.equal(factsGapsOf(events).count, 3)
})

test('a room without facts gaps reports zero instead of an empty object', () => {
  const zero = { count: 0, byKind: {}, byFact: {}, byOwner: {}, last: null, total: 0 }
  assert.deepEqual(factsGapsOf([]), zero)
  assert.deepEqual(factsGapsOf(undefined), zero)
})

test('an event without a kind is counted as unknown, not dropped', () => {
  const gaps = factsGapsOf([{ type: 'turn.facts_missing', payload: { missing: ['goal'] } }])
  assert.equal(gaps.count, 1)
  assert.deepEqual(gaps.byKind, { unknown: 1 })
})
