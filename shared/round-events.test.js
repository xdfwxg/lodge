import assert from 'node:assert/strict'
import test from 'node:test'
import { ROUND_STATE_FIELDS } from './work-round.js'
import { ROUND_FIELD_OWNERS, SEMANTIC_EVENTS, eventInfoOf, eventKindOf } from './round-events.js'
import { IMPLEMENTED_REDUCERS, reduceRound } from './round-reducer.js'

test('every round state field has a registered owner event', () => {
  const missing = ROUND_STATE_FIELDS.filter(field => (ROUND_FIELD_OWNERS[field] ?? []).length === 0)
  assert.deepEqual(missing, [])
  for (const field of ROUND_STATE_FIELDS) {
    for (const type of ROUND_FIELD_OWNERS[field]) {
      assert.notEqual(eventInfoOf(type), null, `${field} 的所有者事件没登记：${type}`)
      assert.ok(['reduced', 'projection'].includes(eventKindOf(type)), `${field} 的所有者必须是 reduced/projection：${type}`)
    }
  }
})

test('legacy patch events are recognized but do not own fields', () => {
  assert.equal(eventKindOf('plan.applied'), 'legacy')
  assert.equal(eventKindOf('round.patched'), 'legacy')
  assert.equal(ROUND_FIELD_OWNERS.plan.includes('plan.applied'), false)
})

test('unknown and room-level events are classified', () => {
  assert.equal(eventInfoOf('nonsense.event'), null)
  assert.equal(eventKindOf('room.paused'), 'roomOnly')
  assert.equal(eventKindOf('chat.turn'), 'roomOnly')
  assert.equal(eventKindOf('state.violation'), 'ignored')
  assert.equal(eventKindOf('obligation.created'), 'projection')
})

test('every reduced event has a reducer or is explicitly store-only', () => {
  const missing = Object.entries(SEMANTIC_EVENTS)
    .filter(([type, info]) => info.kind === 'reduced' && info.storeOnly !== true && !IMPLEMENTED_REDUCERS.has(type))
    .map(([type]) => type)
  assert.deepEqual(missing, [])
})

test('strict replay accepts the history events that real logs contain', () => {
  const history = [
    'turn.completed', 'turn.stale', 'handoff.human', 'handoff.deduped',
    'verifier.verdict', 'round.reconciled', 'round.budget_exceeded',
    'stage.member_done', 'stage.human_release', 'delivery.queued',
    'delivery.delivered', 'review.requested', 'approval.timeout',
    'dispatch.stale', 'base.gap',
  ]
  for (const type of history) {
    assert.doesNotThrow(() => reduceRound({}, { type, payload: {} }, { strict: true }), type)
  }
})
