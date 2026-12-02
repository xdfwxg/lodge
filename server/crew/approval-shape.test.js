import assert from 'node:assert/strict'
import test from 'node:test'
import { shapeAllows, shapeKindsOf, shapeStageOf, withShapeGrant } from './approval-shape.js'

test('the shape belongs to the step that is actually running', () => {
  const studio = {
    stages: [
      { kind: 'deliverable', state: 'done' },
      { kind: 'deliverable', state: 'active' },
      { kind: 'deliverable', state: 'pending' },
    ],
  }
  assert.equal(shapeStageOf(studio), 1)
  // 聊天室没有“这一步”：一律逐次问。
  assert.equal(shapeStageOf({ stages: [] }), null)
  assert.equal(shapeStageOf({}), null)
})

test('a granted kind covers only that step and only that kind', () => {
  const room = { shapeApprovals: { 0: { kinds: ['push'], at: 1 } } }
  assert.deepEqual(shapeKindsOf(room, 0), ['push'])
  assert.equal(shapeAllows(room, 0, 'push'), true)
  assert.equal(shapeAllows(room, 0, 'install'), false)
  // 换一步不继承。
  assert.equal(shapeAllows(room, 1, 'push'), false)
  // 没有这一步，就什么都不覆盖。
  assert.equal(shapeAllows(room, null, 'push'), false)
})

test('the smallest granularity never becomes a step-wide grant', () => {
  // “change”是每一步都问那一档；按步放行它，等于把房间设成不问。
  const room = { shapeApprovals: { 0: { kinds: ['change'], at: 1 } } }
  assert.equal(shapeAllows(room, 0, 'change'), false)
})

test('granting is additive and idempotent', () => {
  const first = withShapeGrant({}, 2, 'push', 10)
  assert.deepEqual(first, { 2: { kinds: ['push'], at: 10 } })
  const second = withShapeGrant(first, 2, 'install', 20)
  assert.deepEqual(second[2].kinds, ['push', 'install'])
  assert.equal(second[2].at, 10, '第一次批准的时间就是这条形状的时间')
  assert.deepEqual(withShapeGrant(second, 2, 'push', 30)[2].kinds, ['push', 'install'])
  // 缺一步或缺一类：保持原样，不造一条空形状。
  assert.deepEqual(withShapeGrant(first, null, 'push'), first)
  assert.deepEqual(withShapeGrant(first, 2, ''), first)
})
