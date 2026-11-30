import assert from 'node:assert/strict'
import test from 'node:test'
import { BUDGET_SPENT, nextBudgetTokens, pauseForBudget } from './budget.js'

const setup = room => {
  let current = { ...room }
  const messages = []
  const events = []
  const emitted = []
  return {
    room: () => current,
    messages,
    events,
    emitted,
    store: {
      updateRoom: (_id, mutate) => {
        const next = structuredClone(current)
        if (mutate(next) === null) return null
        current = next
        return current
      },
      appendMessage: (_id, message) => { messages.push(message); return message },
      appendEvent: (_id, type, detail) => { events.push({ type, detail }) },
    },
  }
}

test('a spent budget pauses the room once, with one message and one event', () => {
  const ctx = setup({ id: 'r1', state: 'active', pauseReason: null })
  assert.equal(pauseForBudget({ store: ctx.store, emit: room => ctx.emitted.push(room), roomId: 'r1', detail: { stage: 1 } }), true)
  assert.equal(ctx.room().state, 'paused')
  assert.equal(ctx.room().pauseReason, 'budget')
  assert.equal(ctx.room().idle, false)
  assert.deepEqual(ctx.messages.map(message => message.text), [BUDGET_SPENT])
  assert.deepEqual(ctx.events, [{ type: 'round.budget_exceeded', detail: { stage: 1 } }])
  assert.equal(ctx.emitted.length, 1)

  // 第二个花钱的入口在同一次停里被叫到：不写第二条消息，也不发第二个暂停事件。
  assert.equal(pauseForBudget({ store: ctx.store, roomId: 'r1' }), false)
  assert.equal(ctx.messages.length, 1)
  assert.equal(ctx.emitted.length, 1)
})

test('a room that is not running is left alone', () => {
  const ctx = setup({ id: 'r1', state: 'stopped' })
  assert.equal(pauseForBudget({ store: ctx.store, roomId: 'r1' }), false)
  assert.equal(ctx.room().state, 'stopped')
  assert.equal(ctx.messages.length, 0)
})

test('resuming a spent budget gives one more share, never zero', () => {
  assert.equal(nextBudgetTokens(1), 2)
  assert.equal(nextBudgetTokens(5_000_000), 10_000_000)
  assert.equal(nextBudgetTokens(undefined), null)
  assert.equal(nextBudgetTokens(0), null)
})
