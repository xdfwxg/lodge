import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { ROOM_STATE } from '../../shared/states.js'
import { enterPause, leavePause } from './pause.js'

const root = fileURLToPath(new URL('.', import.meta.url))

test('pausing records the reason and stops the idle flag', () => {
  const room = { state: ROOM_STATE.active, pauseReason: null, idle: true }
  assert.equal(enterPause(room, 'budget'), true)
  assert.equal(room.state, ROOM_STATE.paused)
  assert.equal(room.pauseReason, 'budget')
  assert.equal(room.idle, false)
})

test('a room that is already stopped is not paused a second way', () => {
  const room = { state: ROOM_STATE.stopped, pauseReason: null, idle: false }
  assert.equal(enterPause(room, 'budget'), false)
  assert.equal(room.state, ROOM_STATE.stopped)
})

test('resuming clears the reason and starts the progress count over', () => {
  const room = { state: ROOM_STATE.paused, pauseReason: 'budget', idle: false, noProgress: 5 }
  assert.equal(leavePause(room), true)
  assert.equal(room.state, ROOM_STATE.active)
  assert.equal(room.pauseReason, null)
  assert.equal(room.idle, false)
  assert.equal(room.noProgress, 0)
})

test('an active room is not resumed twice', () => {
  const room = { state: ROOM_STATE.active, pauseReason: null, noProgress: 2 }
  assert.equal(leavePause(room), false)
  assert.equal(room.noProgress, 2)
})

test('room pause and resume have one writer', () => {
  const files = readdirSync(join(root), { recursive: true })
    .filter(file => file.endsWith('.js') && !file.endsWith('.test.js'))
  const reasonWriters = files
    .filter(file => /current\.pauseReason = (?!null)/.test(readFileSync(join(root, file), 'utf8')))
    .sort()
  const pauseWriters = files
    .filter(file => /current\.state = ROOM_STATE\.paused/.test(readFileSync(join(root, file), 'utf8')))
    .sort()
  assert.deepEqual(reasonWriters, ['pause.js'])
  assert.deepEqual(pauseWriters, ['pause.js'])
})
