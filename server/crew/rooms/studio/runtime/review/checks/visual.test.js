import assert from 'node:assert/strict'
import test from 'node:test'
import { visualCheck } from './visual.js'

const pass = { decision: 'pass', reason: '看起来没问题', visual: { seen: false } }

test('a blank render turns a PASS into a platform rejection', () => {
  const hit = visualCheck({
    judgment: pass,
    pending: { stage: 0, evidenceId: 'e1' },
    room: { previews: [{ stage: 0, evidenceId: 'e1', audit: { blank: true, colors: 0, contrast: 0 } }] },
  })
  assert.equal(hit.replace.decision, 'reject')
  assert.equal(hit.replace.platformRejected, 'visual')
  assert.match(hit.replace.reason, /接近空白/)
})

test('a rendered image that is not blank leaves the judgment alone', () => {
  assert.equal(visualCheck({
    judgment: pass,
    pending: { stage: 0, evidenceId: 'e1' },
    room: { previews: [{ stage: 0, evidenceId: 'e1', audit: { blank: false, colors: 8, contrast: 3 } }] },
  }), null)
})

test('only the current stage and evidence are read', () => {
  const room = {
    previews: [
      { stage: 1, evidenceId: 'old', audit: { blank: true } },
      { stage: 0, evidenceId: 'e1', audit: { blank: false, colors: 8, contrast: 3 } },
    ],
  }
  assert.equal(visualCheck({ judgment: pass, pending: { stage: 0, evidenceId: 'e1' }, room }), null)
})

test('a rejection does not need the platform to rewrite it', () => {
  assert.equal(visualCheck({
    judgment: { decision: 'reject', reason: '空白' },
    pending: { stage: 0, evidenceId: 'e1' },
    room: { previews: [{ stage: 0, evidenceId: 'e1', audit: { blank: true } }] },
  }), null)
})
