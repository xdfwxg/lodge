import assert from 'node:assert/strict'
import test from 'node:test'
import { activateStage, passStage, rewindTo } from './stage-transitions.js'

const stage = (title, state) => ({ title, kind: 'deliverable', state })
const round = stages => ({ stages: stages.map(([title, state]) => stage(title, state)) })

test('passing a stage starts the next one, and only the transition writes stage state', () => {
  const current = round([['实现', 'active'], ['补测试', 'pending'], ['验收与结论', 'pending']])
  const moved = passStage(current, 0, { by: 'system', at: 5 })
  assert.equal(moved.next, 1)
  assert.equal(moved.mergedFinal, -1)
  assert.deepEqual(current.stages.map(item => item.state), ['passed', 'active', 'pending'])
  assert.equal(current.stages[0].passedAt, 5)
  assert.equal(current.stages[1].activatedAt, 5)
  assert.deepEqual(moved.events.map(event => event.type), ['stage.passed'])
})

test('the last work stage confirms the system conclusion in the same move', () => {
  const current = round([['目标对齐', 'passed'], ['实现', 'active'], ['验收与结论', 'pending']])
  const moved = passStage(current, 1, { by: 'system' })
  assert.equal(moved.next, -1)
  assert.equal(moved.mergedFinal, 2)
  assert.deepEqual(current.stages.map(item => item.state), ['passed', 'passed', 'passed'])
  assert.equal(moved.events.length, 2)
})

test('only an active stage can be passed, and only a pending stage can be activated', () => {
  const current = round([['实现', 'passed'], ['补测试', 'active']])
  assert.equal(passStage(current, 0), null)
  assert.equal(passStage(current, 1)?.next, -1)
  assert.equal(activateStage(current, 0), null)
})

test('activating keeps the stage start time the first time', () => {
  const current = round([['实现', 'pending']])
  const first = activateStage(current, 0, { at: 7 })
  assert.equal(current.stages[0].state, 'active')
  assert.equal(current.stages[0].activatedAt, 7)
  assert.equal(first.next, 0)
  current.stages[0].activatedAt = 1
  activateStage(current, 0, { at: 9 })
  assert.equal(current.stages[0].activatedAt, 1)
})

test('rewinding puts the target back to active and everything after it back to pending', () => {
  const current = round([['目标对齐', 'passed'], ['实现', 'passed'], ['补测试', 'active'], ['验收与结论', 'pending']])
  current.stages[1].activatedAt = 1
  const moved = rewindTo(current, 1, { at: 9 })
  assert.deepEqual(current.stages.map(item => item.state), ['passed', 'active', 'pending', 'pending'])
  // 目标步自己的起点保留成新的一次（退回来是重新开始），后面的步没有起点。
  assert.equal(current.stages[1].activatedAt, 9)
  assert.equal('activatedAt' in current.stages[2], false)
  assert.deepEqual(moved.events.map(event => event.type), ['stage.rewind'])
  // 已经 pending 的步不能退回。
  assert.equal(rewindTo(current, 2), null)
})
