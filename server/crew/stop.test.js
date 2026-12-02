import assert from 'node:assert/strict'
import test from 'node:test'
import { stopOf } from './stop.js'
import { PAUSE_REASON, ROOM_STATE } from '../../shared/states.js'

test('a supervisor pause is a human card, not a generic user pause', () => {
  const signal = stopOf({
    id: 'room-1',
    state: ROOM_STATE.paused,
    pauseReason: PAUSE_REASON.supervisor,
    live: true,
  })
  assert.equal(signal.kind, 'supervisor')
  assert.equal(signal.label, '这一步没有心跳了')
  assert.match(signal.detail, /接回/)
})
