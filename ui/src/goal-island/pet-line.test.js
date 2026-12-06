import assert from 'node:assert/strict'
import test from 'node:test'
import { petLineOf } from './pet-line.js'

const CONNECTION = '连接中断，正在重连…'

test('a reconnecting phase is spoken by the pet', () => {
  assert.equal(petLineOf(null, { phase: 'reconnecting' }), CONNECTION)
})

test('a connection signal is spoken even when the phase is live', () => {
  assert.equal(
    petLineOf({ needsYou: { kind: 'connection' } }, { phase: 'live' }),
    CONNECTION,
  )
})

test('an mcp connection is the same ambient line', () => {
  assert.equal(petLineOf({ needsYou: { kind: 'mcp' } }), CONNECTION)
})

test('the pet yields to anything that needs the user', () => {
  const kinds = [
    'approval',
    'question',
    'decision',
    'blocked',
    'budget',
    'supervisor',
    'review-timeout',
    'merge',
    'error',
    'stalled',
    'parallel',
    'idle',
  ]
  for (const kind of kinds) {
    assert.equal(
      petLineOf({ needsYou: { kind } }, { phase: 'reconnecting' }),
      '',
      kind,
    )
  }
})

test('a live room with no signal leaves the pet quiet', () => {
  assert.equal(petLineOf({}, { phase: 'live' }), '')
  assert.equal(petLineOf(), '')
})

test('the pet speaks one line, not a block', () => {
  assert.equal(petLineOf(null, { phase: 'reconnecting' }).includes('\n'), false)
})
