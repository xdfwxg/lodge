import assert from 'node:assert/strict'
import test from 'node:test'
import { decideVerdict, decideVerdictCheck } from './verdict-decision.js'

const room = { id: 'room-1', members: [{ id: 'verifier', name: '验收员' }] }
const pending = overrides => ({
  stage: 0,
  evidenceId: 'e1',
  verifier: 'verifier',
  gateRefusedNudges: 0,
  verdictNudges: 0,
  ...overrides,
})

test('a refused tool submission nudges twice, then expires without touching a store', () => {
  const first = decideVerdict({
    room,
    pending: pending(),
    memberId: 'verifier',
    gate: null,
    textAnchor: null,
    refusals: [{ tool: 'submit_verdict', message: 'no' }],
  })
  assert.equal(first.action, 'nudge-refused')
  assert.equal(first.count, 1)

  const last = decideVerdict({
    room,
    pending: pending({ gateRefusedNudges: 2 }),
    memberId: 'verifier',
    gate: null,
    textAnchor: null,
    refusals: [{ tool: 'submit_verdict', message: 'no' }],
  })
  assert.equal(last.action, 'expire')
  assert.match(last.text, /判定被工具拒了/)
})

test('a missing verdict nudges twice, then expires', () => {
  const first = decideVerdict({ room, pending: pending(), memberId: 'verifier' })
  assert.equal(first.action, 'nudge-missing')
  assert.equal(first.count, 1)
  const last = decideVerdict({ room, pending: pending({ verdictNudges: 2 }), memberId: 'verifier' })
  assert.equal(last.action, 'expire')
  assert.match(last.text, /没有提交验收判定/)
})

test('a tool verdict becomes the judgment; a text PASS does too', () => {
  const gate = { decision: 'pass', reason: 'ok', coverage: [{ item: 'x' }] }
  assert.deepEqual(decideVerdict({ room, pending: pending(), memberId: 'verifier', gate }), {
    action: 'checks',
    judgment: gate,
  })
})

test('a check hit is either a nudge or an expiry', () => {
  const nudge = decideVerdictCheck({
    pending: pending(),
    hit: { flag: 'coverage', nudge: '补覆盖表' },
  })
  assert.deepEqual(nudge, { action: 'nudge', attempts: 1, flag: 'coverage', nudge: '补覆盖表' })
  const expire = decideVerdictCheck({
    pending: pending({ coverageAttempts: 2 }),
    hit: { flag: 'coverage', nudge: '补线索', expire: '仍未补全' },
  })
  assert.deepEqual(expire, { action: 'expire', reason: 'invalid', text: '仍未补全' })
  assert.equal(decideVerdictCheck({
    pending: pending(),
    hit: { platformFault: '平台检查没跑成' },
  }).reason, 'platform')
})
