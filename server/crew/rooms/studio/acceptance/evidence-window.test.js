import assert from 'node:assert/strict'
import test from 'node:test'
import { evidenceWindowOf } from './evidence-window.js'

const messages = [
  { kind: 'evidence', seq: 1, meta: { stage: 0 } },
  { kind: 'rework', seq: 2, meta: { stage: 0 } },
  { kind: 'evidence', seq: 3, meta: { stage: 1 } },
  { kind: 'evidence', seq: 4, meta: { stage: 0 } },
]

test('only evidence returned after the last rework counts', () => {
  assert.deepEqual(evidenceWindowOf({ messages, stageIndex: 0 }).map(message => message.seq), [4])
})

test('another stage keeps its own window', () => {
  assert.deepEqual(evidenceWindowOf({ messages, stageIndex: 1 }).map(message => message.seq), [3])
})

test('a stage with no rework counts all of its evidence', () => {
  assert.deepEqual(evidenceWindowOf({ messages, stageIndex: 2 }), [])
})
