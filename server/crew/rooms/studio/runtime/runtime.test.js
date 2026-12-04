import assert from 'node:assert/strict'
import test from 'node:test'
import { busyBaseDeferral } from './runtime.js'

test('a busy base group defers the effect instead of failing it', () => {
  const retryAt = busyBaseDeferral({
    error: Object.assign(new Error('base 409 /api/groups/x/messages'), { status: 409 }),
    createdAt: 1_000,
    now: 10_000,
  })
  assert.equal(retryAt, 15_000)
  assert.equal(busyBaseDeferral({
    error: new Error('base 409 /api/groups/x/messages: {"error":"这一轮还在跑；先等它结束"}'),
    createdAt: 1_000,
    now: 10_000,
  }), 15_000)
})

test('other errors, and a busy group that never frees up, are real failures', () => {
  assert.equal(busyBaseDeferral({ error: new Error('没有配置命令执行端口'), createdAt: 0, now: 10_000 }), null)
  assert.equal(busyBaseDeferral({
    error: new Error('这一轮还在跑'),
    createdAt: 0,
    now: 31 * 60_000,
  }), null)
})
