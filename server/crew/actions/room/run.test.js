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
    store: {
      updateRound: (_id, mutate) => {
        const change = mutate(room)
        return change === null ? null : room
      },
    },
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
    updateRound: (_id, mutate) => {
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

test('saying “继续” after a budget pause gives the round one more share', async () => {
  const { actions, room } = setup({ state: 'paused', pauseReason: 'budget', budgetTokens: 1_000 })
  const result = await actions.resume({ room, readBody: async () => ({}) })
  assert.equal(result.ok, true)
  assert.equal(room.state, 'active')
  assert.equal(room.pauseReason, null)
  assert.equal(room.budgetTokens, 2_000, '不加上限，下一句话会立刻又停')
})

test('resuming for any other reason leaves the budget alone', async () => {
  const { actions, room } = setup({ state: 'paused', pauseReason: 'connection', budgetTokens: 1_000 })
  const result = await actions.resume({ room, readBody: async () => ({}) })
  assert.equal(result.ok, true)
  assert.equal(room.budgetTokens, 1_000)
})
