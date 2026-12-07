import assert from 'node:assert/strict'
import test from 'node:test'
import { contractRelaysUsedOf, stopForContractBudget, stopForReworkBudget } from './rework-budget.js'

test('running out of rework stops the stage and asks the person, without another round', () => {
  const messages = []
  let round = { blocked: null, openQuestion: '' }
  const store = {
    appendMessage: (_roomId, message) => messages.push(message),
    updateRound: (_roomId, mutate) => {
      const next = structuredClone(round)
      const change = mutate(next)
      if (change === null) return null
      round = next
      return { room: {}, events: change.events ?? [] }
    },
  }
  assert.equal(stopForReworkBudget({ store, roomId: 'room-1', stage: 2 }), true)
  assert.equal(round.blocked.reason, 'rework-budget')
  assert.equal(round.blocked.stage, 2)
  assert.match(round.openQuestion, /退回 3 次/)
  assert.equal(messages.at(-1).meta.kind, 'rework_budget')
})

test('a question already waiting is not overwritten by the budget notice', () => {
  const store = {
    appendMessage: () => {},
    updateRound: () => null,
  }
  assert.equal(stopForReworkBudget({ store, roomId: 'room-1', stage: 0 }), true)
})

test('gap and example relays count against the same stage budget', () => {
  const events = [
    { type: 'review.contract_gap_routed', payload: { stage: 1 } },
    { type: 'review.example_routed', payload: { stage: 1 } },
    { type: 'review.contract_gap_routed', payload: { stage: 2 } },
    { type: 'review.gap_deferred', payload: { stage: 1 } },
  ]
  assert.equal(contractRelaysUsedOf({ events, stage: 1 }), 2)
  assert.equal(contractRelaysUsedOf({ events, stage: 2 }), 1)
  assert.equal(contractRelaysUsedOf({ events }), 0)
})

test('running out of contract relays stops the stage and asks the person', () => {
  const messages = []
  let round = { blocked: null, openQuestion: '' }
  const store = {
    appendMessage: (_roomId, message) => messages.push(message),
    updateRound: (_roomId, mutate) => {
      const next = structuredClone(round)
      const change = mutate(next)
      if (change === null) return null
      round = next
      return { room: {}, events: change.events ?? [] }
    },
  }
  assert.equal(stopForContractBudget({ store, roomId: 'room-1', stage: 1 }), true)
  assert.equal(round.blocked.reason, 'contract-budget')
  assert.equal(round.blocked.stage, 1)
  assert.match(round.openQuestion, /验收要求/)
  assert.equal(messages.at(-1).meta.kind, 'contract_budget')
})
