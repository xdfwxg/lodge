import assert from 'node:assert/strict'
import test from 'node:test'
import { createRunActions } from './run.js'

const setup = (overrides = {}) => {
  const room = {
    id: 'r1',
    state: 'active',
    live: true,
    roomType: 'studio',
    pauseReason: null,
    ...overrides,
  }
  const calls = { cancel: 0 }
  const actions = createRunActions({
    store: {},
    live: {
      isAttached: () => true,
      cancel: async () => { calls.cancel += 1; return { cancelled: true } },
    },
    emit: () => {},
    stages: {},
    readRoom: () => room,
    updateRoom: (_id, mutate) => {
      const change = mutate(room)
      return change === null ? null : room
    },
  })
  return { actions, room, calls }
}

test('the studio stop square pauses the whole round, not just the reply', async () => {
  const { actions, room, calls } = setup()
  const result = await actions.interrupt({ room })
  assert.equal(result.ok, true)
  assert.equal(room.state, 'paused')
  assert.equal(room.pauseReason, 'user')
  assert.equal(calls.cancel, 1)
})

test('a room that is not running cannot be stopped', async () => {
  const { actions, room, calls } = setup({ state: 'paused' })
  const result = await actions.interrupt({ room })
  assert.equal(result.ok, false)
  assert.equal(calls.cancel, 0)
})
