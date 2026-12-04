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
