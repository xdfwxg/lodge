import assert from 'node:assert/strict'
import test from 'node:test'
import { liveOf } from './room-live.js'

const item = (id, kind, over = {}) => ({
  id,
  kind,
  status: kind === 'block' ? 'blocked' : kind === 'decision' ? 'running' : 'done',
  at: 1,
  seq: 1,
  actor: 'worker',
  actorName: '执行官',
  summary: '',
  ...over,
})

test('the island follows the last room item', () => {
  const live = liveOf([
    item('p1', 'plan', { actor: 'planner', actorName: '规划师', summary: '拆一步' }),
    item('w1', 'work', { summary: '写 hello.txt' }),
  ])
  assert.equal(live.mode, 'work')
  assert.match(live.text, /执行官 在做：写 hello.txt/)
  assert.equal(live.action, 'view-progress')
})

test('an open decision outranks later work', () => {
  const live = liveOf([
    item('w1', 'work', { at: 2 }),
    item('d1', 'decision', { at: 1, summary: '选哪个？', actor: 'planner', actorName: '规划师' }),
  ])
  assert.equal(live.mode, 'decision')
  assert.equal(live.text, '选哪个？')
  assert.equal(live.action, 'open-decision')
})

test('a delivered chain ends on the result', () => {
  const live = liveOf([
    item('w1', 'work', { at: 2 }),
    item('r1', 'result', { at: 3, summary: '保存后刷新仍生效', actor: 'platform', actorName: '平台' }),
  ])
  assert.equal(live.mode, 'result')
  assert.match(live.text, /已交付：保存后刷新仍生效/)
  assert.equal(live.action, 'view-result')
})

test('an empty chain has no live state', () => {
  assert.equal(liveOf([]), null)
  assert.equal(liveOf([{ id: 't1', kind: 'talk' }]), null)
})
