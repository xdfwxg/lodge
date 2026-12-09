import assert from 'node:assert/strict'
import test from 'node:test'
import { ROUND_STATE_FIELDS } from './work-round.js'
import { ROUND_FIELD_OWNERS, eventInfoOf, eventKindOf } from './round-events.js'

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
