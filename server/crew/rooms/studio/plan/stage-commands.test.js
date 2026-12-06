import assert from 'node:assert/strict'
import test from 'node:test'
import { decideAccept, decideRetry, decideRework, decideRewind } from './stage-commands.js'

const room = overrides => ({
  id: 'room-1',
  state: 'active',
  busyMembers: [],
  stages: [
    { title: '实现', kind: 'deliverable', state: 'active' },
    { title: '验收', kind: 'deliverable', state: 'pending' },
  ],
  workRound: { id: 'round-1', status: 'active' },
  ...overrides,
})

test('accept treats an already-passed final stage as a missing completion, and an earlier one as idempotent success', () => {
  const finalRoom = room({
    stages: [{ title: '实现', kind: 'deliverable', state: 'passed' }],
  })
  assert.deepEqual(decideAccept({ room: finalRoom, body: { stage: 0 }, messages: [] }), {
    ok: true,
    action: 'complete',
  })
  const earlier = room({
    stages: [
      { title: '实现', kind: 'deliverable', state: 'passed' },
      { title: '验收', kind: 'deliverable', state: 'pending' },
    ],
  })
  assert.deepEqual(decideAccept({ room: earlier, body: { stage: 0 }, messages: [] }), {
    ok: true,
    action: 'return',
  })
})

test('accept refuses without a verifier PASS before any store write', () => {
  const decision = decideAccept({ room: room(), body: { stage: 0 }, messages: [] })
  assert.equal(decision.ok, false)
  assert.equal(typeof decision.text, 'string')
})

test('retry decides between a whole rework and a single branch', () => {
  const whole = decideRetry({ room: room(), body: { stage: 0, note: '' } })
  assert.deepEqual(whole, { ok: true, action: 'rework', note: '按当前目标再试一次。' })

  const branch = decideRetry({
    room: room(),
    body: { stage: 0, memberId: 'worker', note: '再试' },
    branchMemberIds: ['worker'],
    at: 9,
  })
  assert.equal(branch.action, 'retry')
  assert.equal(branch.message.meta.requestedAt, 9)
  assert.equal(branch.message.text, '再试')

  const missing = decideRetry({ room: room(), body: { stage: 0, memberId: 'other' }, branchMemberIds: ['worker'] })
  assert.equal(missing.code, 'invalid')
})

test('rework refuses a busy room or a non-active stage without touching a store', () => {
  assert.equal(decideRework({ room: room({ busyMembers: ['worker'] }), body: { stage: 0 } }).code, 'conflict')
  assert.equal(decideRework({ room: room(), body: { stage: 0 }, reviewBusy: true }).text, '验收员还在看，等结论出来再继续')
  assert.equal(decideRework({
    room: room({ stages: [{ title: '实现', kind: 'deliverable', state: 'passed' }] }),
    body: { stage: 0 },
  }).code, 'conflict')
  const decision = decideRework({ room: room(), body: { stage: 0 }, at: 7 })
  assert.equal(decision.auto, true)
  assert.equal(decision.message.text, '你让这一步重新做了一遍。')
  assert.equal(decision.message.meta.requestedAt, 7)
})

test('rewind reports the alignment rule before a busy room or a running review', () => {
  const alignment = room({
    busyMembers: ['worker'],
    stages: [{ title: '目标对齐', kind: 'decision', spine: true, state: 'passed' }],
  })
  assert.match(
    decideRewind({ room: alignment, body: { stage: 0, note: '再补一句' } }).text,
    /对齐已经定稿/,
  )
  assert.match(
    decideRewind({ room: room(), body: { stage: 0, note: '再补一句' }, reviewBusy: true }).text,
    /验收员还在看/,
  )
})

test('rewind requires a note and leaves later-stage messages to the caller', () => {
  assert.equal(decideRewind({ room: room(), body: { stage: 0 } }).code, 'invalid')
  const decision = decideRewind({ room: room(), body: { stage: 0, note: '补一句' }, at: 11 })
  assert.equal(decision.action, 'rewind')
  assert.equal(decision.message.meta.requestedAt, 11)
  assert.deepEqual(decision.laterMessages.map(item => item.meta.stage), [1])
})

test('rewinding to the alignment step is refused instead of stalling the room', () => {
  // 一轮只收一次方案：退回对齐以后没有入口再提交方案，房间会停在原地。
  const aligned = room({
    stages: [
      { title: '目标对齐', kind: 'decision', spine: true, state: 'passed' },
      { title: '实现', kind: 'deliverable', state: 'active' },
      { title: '验收与结论', kind: 'decision', spine: true, state: 'pending' },
    ],
  })
  const decision = decideRewind({ room: aligned, body: { stage: 0, note: '方案不对' } })
  assert.equal(decision.ok, false)
  assert.match(decision.text, /对齐已经定稿/)
  // 工作步骤照常可以退回。
  const work = decideRewind({ room: aligned, body: { stage: 1, note: '改实现' } })
  assert.equal(work.ok, true)
})
