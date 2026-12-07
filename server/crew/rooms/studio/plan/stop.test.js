import assert from 'node:assert/strict'
import test from 'node:test'
import { studioStop } from './stop.js'

test('a delivery blocker is a blocked stop, not a non-actionable signoff', () => {
  const room = {
    id: 'room-1',
    state: 'active',
    assignments: [],
    blocked: { stage: 0, reason: 'delivery', text: '这一步改过工作包之外的文件：tools/outside.mjs；先处理再验收。' },
    stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
    verifiers: ['verifier'],
    workers: ['worker'],
    members: [
      { id: 'worker', role: 'worker', roleKind: 'executor' },
      { id: 'verifier', role: 'verifier', roleKind: 'verifier' },
    ],
  }
  const messages = [
    { id: 'e-1', seq: 1, kind: 'evidence', meta: { stage: 0, kind: 'result' } },
    { id: 'v-1', seq: 2, kind: 'verdict', authorId: 'verifier', meta: { stage: 0, pass: true, evidenceId: 'e-1' } },
  ]
  const stop = studioStop(room, messages)
  assert.equal(stop.kind, 'blocked')
  assert.match(stop.detail, /工作包之外/)
  assert.equal(stop.actionable, undefined)
})
