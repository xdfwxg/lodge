import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeAskDecision } from '../../../../../shared/decision.js'
import { applyDecisionDefault } from './decision-default.js'

const card = (overrides = {}) => normalizeAskDecision({
  id: 'd1',
  stage: 0,
  at: 1_000,
  input: {
    question: '走哪条路？',
    options: [
      { id: 'keep-local', title: '保留本地', effect: '不覆盖刚改的内容' },
      { id: 'take-remote', title: '用远端', effect: '当前页回到远端版本' },
    ],
    recommended: 'keep-local',
    reversible: true,
    ...overrides,
  },
}).decision

const fakeStore = room => {
  const view = { members: [{ id: 'planner', role: 'lead' }], ...room }
  const messages = []
  const changes = []
  return {
    view,
    messages,
    changes,
    readRoom: () => view,
    updateRound: (_roomId, mutate) => {
      const change = mutate(view)
      if (change === null) return null
      changes.push(change)
      return { view, change }
    },
    appendMessage: (_roomId, message) => {
      messages.push(message)
      return message
    },
  }
}

test('a reversible card that waited long enough continues with its recommendation', async () => {
  const store = fakeStore({ pendingDecision: card() })
  const sent = []
  const result = await applyDecisionDefault({
    store,
    roomId: 'room-1',
    now: 1_000 + 2 * 60_000,
    sendToMember: async (...args) => { sent.push(args) },
  })
  assert.equal(result, true)
  assert.equal(store.view.pendingDecision.status, 'answered')
  assert.equal(store.view.pendingDecision.answer.optionId, 'keep-local')
  assert.equal(store.view.pendingDecision.answer.source, 'default')
  assert.equal(store.changes.at(-1).events[0].type, 'decision.defaulted')
  // 账本说清是平台按推荐项走的，不冒充用户选择。
  assert.equal(store.messages.at(-1).meta.kind, 'decision_default')
  assert.match(store.messages.at(-1).text, /先按推荐项继续：保留本地/)
  assert.equal(sent.length, 1)
  assert.equal(sent[0][0], 'room-1')
  assert.equal(sent[0][1], 'planner')
  assert.match(sent[0][2], /平台按推荐项继续：保留本地/)
})

test('an irreversible card keeps waiting, and a reversible one keeps waiting until its time', async () => {
  const fixed = fakeStore({ pendingDecision: card({ reversible: false }) })
  assert.equal(await applyDecisionDefault({ store: fixed, roomId: 'room-1', now: 10_000_000 }), false)
  assert.equal(fixed.view.pendingDecision.status, 'open')
  const early = fakeStore({ pendingDecision: card() })
  assert.equal(await applyDecisionDefault({ store: early, roomId: 'room-1', now: 1_000 }), false)
  assert.equal(early.view.pendingDecision.status, 'open')
})
