import assert from 'node:assert/strict'
import test from 'node:test'
import { boundaryRetryNoteOf } from './boundary-note.js'
import { BLOCKED_REASON } from './states.js'

test('a turn stopped by the write boundary is told what to do next time', () => {
  const note = boundaryRetryNoteOf({
    reason: BLOCKED_REASON.boundary,
    source: 'turn',
    files: ['tools/check.mjs', 'README.md'],
  })
  assert.match(note, /tools\/check\.mjs、README\.md/)
  assert.match(note, /request_scope/)
  assert.match(note, /交回摘要/)
})

test('only a mid-turn boundary stop carries the note', () => {
  // 交回时的退回、别的停因都有自己的文案；这里不重复，也不写空话。
  assert.equal(boundaryRetryNoteOf({ reason: BLOCKED_REASON.boundary, source: 'result', files: ['a'] }), '')
  assert.equal(boundaryRetryNoteOf({ reason: BLOCKED_REASON.setup, source: 'turn', files: ['a'] }), '')
  assert.equal(boundaryRetryNoteOf({ reason: BLOCKED_REASON.boundary, source: 'turn', files: [] }), '')
  assert.equal(boundaryRetryNoteOf(null), '')
})
