import assert from 'node:assert/strict'
import test from 'node:test'
import { evidenceRefsCheck } from './evidence-refs.js'

const pending = {
  stage: 0,
  changedFiles: ['src/a.js'],
  acceptance: [{ id: 'c1', status: 'passed' }],
}
const room = { previews: [{ id: 'p1', stage: 0 }, { id: 'p2', stage: 1 }] }
const pass = (row = {}) => ({
  decision: 'pass',
  judgments: [{ clauseId: 'c1', decision: 'pass', evidence: '核对过', ...row }],
})

test('a pass judgment citing a real evidence id is accepted', () => {
  assert.equal(evidenceRefsCheck({ pending, room, judgment: pass({ evidenceRefs: ['check:c1'] }) }), null)
  assert.equal(evidenceRefsCheck({ pending, room, judgment: pass({ evidenceRefs: ['file:src/a.js'] }) }), null)
  assert.equal(evidenceRefsCheck({ pending, room, judgment: pass({ evidenceRefs: ['preview:p1'] }) }), null)
})

test('a pass judgment without refs is nudged with the ids this beat can cite', () => {
  const hit = evidenceRefsCheck({ pending, room, judgment: pass() })
  assert.equal(hit.flag, 'evidenceRefsNudged')
  assert.match(hit.nudge, /check:c1/)
  assert.match(hit.nudge, /file:src\/a\.js/)
  // 别的阶段的预览不能拿来充当这一步的证据。
  assert.doesNotMatch(hit.nudge, /preview:p2/)
})

test('an unknown or foreign ref does not count', () => {
  assert.equal(evidenceRefsCheck({ pending, room, judgment: pass({ evidenceRefs: ['check:made-up'] }) }).flag, 'evidenceRefsNudged')
  assert.equal(evidenceRefsCheck({ pending, room, judgment: pass({ evidenceRefs: ['preview:p2'] }) }).flag, 'evidenceRefsNudged')
})

test('no citable ids means no reference demand', () => {
  assert.equal(evidenceRefsCheck({
    pending: { stage: 0, changedFiles: [], acceptance: [] },
    room: { previews: [] },
    judgment: pass(),
  }), null)
})

test('uncertain does not have to cite evidence', () => {
  assert.equal(evidenceRefsCheck({
    pending,
    room,
    judgment: { decision: 'pass', judgments: [{ clauseId: 'c1', decision: 'uncertain', evidence: '判不了' }] },
  }), null)
})

test('a platform rejection is not asked for refs', () => {
  assert.equal(evidenceRefsCheck({
    pending,
    room,
    judgment: { ...pass(), platformRejected: 'acceptance' },
  }), null)
})
