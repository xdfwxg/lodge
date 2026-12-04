import assert from 'node:assert/strict'
import test from 'node:test'
import { pooledMap } from './pool.mjs'

test('the pool keeps result order and respects the concurrency limit', async () => {
  let active = 0
  let peak = 0
  const results = await pooledMap([1, 2, 3, 4, 5], 2, async value => {
    active += 1
    peak = Math.max(peak, active)
    await new Promise(resolve => setTimeout(resolve, value === 1 ? 30 : 5))
    active -= 1
    return value * 10
  })
  // 完成顺序是 2、3、4、5、1，但结果仍按输入顺序放回。
  assert.deepEqual(results, [10, 20, 30, 40, 50])
  assert.ok(peak <= 2, `peak ${peak} stays within the limit`)
  assert.ok(peak >= 2, 'the pool actually runs work in parallel')
})

test('a limit larger than the work, and an empty list, are both fine', async () => {
  assert.deepEqual(await pooledMap([1], 5, async value => value), [1])
  assert.deepEqual(await pooledMap([], 3, async value => value), [])
  // 非法上限退回 1，不并发。
  assert.deepEqual(await pooledMap([1, 2], 0, async value => value), [1, 2])
})
