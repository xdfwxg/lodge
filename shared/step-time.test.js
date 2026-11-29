import assert from 'node:assert/strict'
import test from 'node:test'
import { clockTextOf, slowestStepOf, slowStepTextOf } from './step-time.js'

test('durations read as people say them', () => {
  assert.equal(clockTextOf(48_000), '48 秒')
  assert.equal(clockTextOf(134_000), '2 分 14 秒')
  assert.equal(clockTextOf(120_000), '2 分')
  assert.equal(clockTextOf(3_780_000), '1 小时 3 分')
})

test('a fast step explains nothing', () => {
  const stages = [{ title: 'impl' }]
  const times = [{ stage: 0, roleKind: 'executor', ms: 37_000 }]
  assert.equal(slowestStepOf({ stages, times }), null)
  assert.equal(slowStepTextOf({ stages, times }), '')
})

test('the slowest step names its total and who took most of it', () => {
  const stages = [{ title: 'plan' }, { title: 'impl' }]
  const times = [
    { stage: 0, roleKind: 'planner', ms: 14_000 },
    { stage: 1, roleKind: 'executor', ms: 37_000 },
    { stage: 1, roleKind: 'verifier', ms: 135_000 },
  ]
  const slow = slowestStepOf({ stages, times })
  assert.equal(slow.index, 1)
  assert.equal(slow.totalMs, 172_000)
  assert.equal(slow.dominant.roleKind, 'verifier')
  assert.equal(slowStepTextOf({ stages, times }), '第 2 步用了 2 分 52 秒，其中验收 2 分 15 秒')
})

test('a step split between two roles reports only the total', () => {
  const stages = [{ title: 'impl' }]
  const times = [
    { stage: 0, roleKind: 'executor', ms: 70_000 },
    { stage: 0, roleKind: 'verifier', ms: 65_000 },
  ]
  // 一半一半：点名就是把事实说成判断。
  assert.equal(slowestStepOf({ stages, times }).dominant, null)
  assert.equal(slowStepTextOf({ stages, times }), '第 1 步用了 2 分 15 秒')
})

test('turns without a role still count toward the total', () => {
  const stages = [{ title: 'impl' }]
  const times = [
    { stage: 0, roleKind: 'verifier', ms: 130_000 },
    { stage: 0, roleKind: 'unknown', ms: 20_000 },
  ]
  assert.equal(slowStepTextOf({ stages, times }), '第 1 步用了 2 分 30 秒，其中验收 2 分 10 秒')
})
