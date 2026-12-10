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
})

test('a room without facts gaps reports zero instead of an empty object', () => {
  assert.deepEqual(factsGapsOf([]), { count: 0, byKind: {}, byFact: {}, byOwner: {}, last: null })
  assert.deepEqual(factsGapsOf(undefined), { count: 0, byKind: {}, byFact: {}, byOwner: {}, last: null })
})

test('an event without a kind is counted as unknown, not dropped', () => {
  const gaps = factsGapsOf([{ type: 'turn.facts_missing', payload: { missing: ['goal'] } }])
  assert.equal(gaps.count, 1)
  assert.deepEqual(gaps.byKind, { unknown: 1 })
})
