import assert from 'node:assert/strict'
import test from 'node:test'
import { createReviewSession } from './session.js'

const store = { appendEvent: () => {} }
const roundOf = ids => ({
  stage: 0,
  total: ids.length,
  required: ids.length,
  requests: new Map(ids.map(id => [id, { verifier: id, stage: 0 }])),
})

test('a verifier re-requested in the next round is not treated as a late reply to the old one', () => {
  // 真房：验收员第一回合没跑完，平台重发复核；第二回合交了判定，却被当“旧回合的迟到者”吞掉，房间一直等。
  const session = createReviewSession({ store, roomId: 'room-1', deliver: () => {} })
  session.begin(roundOf(['verifier']))
  session.dropRound()
  session.begin(roundOf(['verifier']))
  assert.equal(session.takeStale('verifier'), false)
  assert.equal(session.isBusy(), true)
})

test('a verifier dropped without a new request still counts as a late reply', () => {
  const session = createReviewSession({ store, roomId: 'room-1', deliver: () => {} })
  session.begin(roundOf(['verifier', 'other']))
  session.dropRound()
  // 新一轮只请求了另一位：旧验收员的迟到判定仍然要被忽略。
  session.begin(roundOf(['other']))
  assert.equal(session.takeStale('verifier'), true)
  assert.equal(session.takeStale('other'), false)
})

test('a nudge that cannot be delivered expires the review instead of hanging it', async () => {
  const messages = []
  const store = { appendEvent: () => {}, appendMessage: (_roomId, message) => { messages.push(message); return message } }
  const session = createReviewSession({
    store,
    roomId: 'room-1',
    deliver: async () => { throw new Error('base 409 这一轮还在跑') },
  })
  const request = { verifier: 'verifier', stage: 0 }
  session.begin({
    stage: 0,
    total: 1,
    required: 1,
    passed: 0,
    requests: new Map([['verifier', request]]),
  })
  await session.deliver(request, '再交一次判定')
  assert.equal(session.isBusy(), false)
  const receipt = messages.find(message => message.meta?.kind === 'review_timeout')
  assert.ok(receipt)
  assert.equal(receipt.meta.reason, 'platform')
  assert.match(receipt.text, /再叫一次复核/)
})

test('the session writes a checkpoint and a new session restores it', () => {
  const events = []
  const store = {
    appendEvent: () => {},
    updateRound: (_roomId, mutate) => {
      const change = mutate({})
      for (const event of change?.events ?? []) events.push(event)
      return {}
    },
  }
  const session = createReviewSession({ store, roomId: 'room-1', deliver: () => {} })
  const request = { verifier: 'verifier', stage: 0, evidenceId: 'e-1', assignment: { id: 'a-1' } }
  session.begin({
    stage: 0,
    evidenceId: 'e-1',
    total: 1,
    required: 1,
    requests: new Map([['verifier', request]]),
  })
  const checkpoint = events.find(event => event.type === 'review.synced')
  assert.ok(checkpoint)
  assert.equal(checkpoint.payload.review.active, true)
  assert.equal(checkpoint.payload.review.round.requests.verifier.evidenceId, 'e-1')

  const restored = createReviewSession({ store, roomId: 'room-1', deliver: () => {}, initial: checkpoint.payload.review })
  assert.equal(restored.isBusy(), true)
  assert.equal(restored.requestOf('verifier').evidenceId, 'e-1')
  assert.equal(restored.requestOf('verifier').assignment.id, 'a-1')
})

test('a session with no checkpoint starts empty', () => {
  const session = createReviewSession({ store: { appendEvent: () => {} }, roomId: 'room-1', deliver: () => {} })
  assert.equal(session.current(), null)
  assert.equal(session.isBusy(), false)
})

test('a turn started after the new request is accepted despite the old stale mark', () => {
  // 真房：复核重开后，验收员的新回合被判成旧拍迟到者吞掉，房间一直挂在“验收员还在看”。
  const session = createReviewSession({ store, roomId: 'room-1', deliver: () => {} })
  session.begin(roundOf(['verifier']))
  session.dropRound()
  // 实际派发顺序：begin 时请求表还是空的，请求随后逐人加入。
  session.begin({ stage: 0, total: 1, required: 1, requests: new Map() })
  session.attach('verifier', { verifier: 'verifier', stage: 0, requestedAt: 1_000 })
  assert.equal(session.takeStale('verifier', { startedAt: 1_001 }), false)
  assert.equal(session.isBusy(), true)
  assert.equal(session.requestOf('verifier').requestedAt, 1_000)
})

test('an old turn started before the new request is still ignored', () => {
  const session = createReviewSession({ store, roomId: 'room-1', deliver: () => {} })
  session.begin(roundOf(['verifier']))
  session.dropRound()
  session.begin({ stage: 0, total: 1, required: 1, requests: new Map() })
  session.attach('verifier', { verifier: 'verifier', stage: 0, requestedAt: 1_000 })
  assert.equal(session.takeStale('verifier', { startedAt: 999 }), true)
  assert.equal(session.isBusy(), true)
})
