import assert from 'node:assert/strict'
import test from 'node:test'
import { evidenceStageOf, evidenceView, isEvidence, isResultEvidence } from './evidence.js'

const message = (id, stage, extra = {}) => ({
  id, kind: 'evidence', seq: Number(id.slice(1)), authorId: 'worker',
  meta: { stage, kind: 'turn', ...extra },
})
const messages = [
  { id: 't0', kind: 'text', seq: 1, meta: {} },
  message('e2', 0),
  message('e3', 0, { kind: 'result' }),
  message('e4', 1),
  { id: 't5', kind: 'text', seq: 5, meta: {} },
  message('e6', 1, { kind: 'result', simulated: true }),
]

test('the view only carries evidence, and knows its shape', () => {
  const view = evidenceView(messages)
  assert.deepEqual(view.all.map(item => item.id), ['e2', 'e3', 'e4', 'e6'])
  assert.deepEqual(view.results.map(item => item.id), ['e3', 'e6'])
  assert.equal(isEvidence(messages[1]), true)
  assert.equal(isResultEvidence(messages[1]), false)
  assert.equal(isResultEvidence(messages[2]), true)
  assert.equal(evidenceStageOf({ meta: {} }), 0)
})

test('a stage lookup honours the floor, the shape and an extra condition', () => {
  const view = evidenceView(messages)
  assert.equal(view.forStage(0).id, 'e3')
  assert.equal(view.forStage(0, { after: 2 }).id, 'e3')
  assert.equal(view.forStage(0, { after: 3 }), undefined)
  assert.equal(view.resultForStage(1).id, 'e6')
  assert.equal(view.forStage(1, { where: item => item.meta.simulated !== true }).id, 'e4')
  assert.deepEqual(view.forStageAll(1).map(item => item.id), ['e4', 'e6'])
})

test('has and last answer the two shortcut questions', () => {
  const view = evidenceView(messages)
  assert.equal(view.has(item => item.authorId === 'worker'), true)
  assert.equal(view.has(item => item.authorId === 'nobody'), false)
  assert.equal(view.last().id, 'e6')
  assert.equal(evidenceView([]).last(), undefined)
})
