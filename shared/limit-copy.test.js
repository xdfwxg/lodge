import assert from 'node:assert/strict'
import test from 'node:test'
import { limitCopyOf } from './limit-copy.js'

test('a memory fuse names the limit, the measured total, the process count and the biggest groups', () => {
  const copy = limitCopyOf({
    kind: 'memory',
    limitMb: 2048,
    measuredBytes: 3_221_225_472,
    processes: 41,
    groups: [
      { name: 'node', count: 30, bytes: 1_610_612_736 },
      { name: 'pi', count: 1, bytes: 82_837_504 },
    ],
  })
  assert.match(copy, /内存上限（2048 MB）/)
  assert.match(copy, /量到 3\.0 GB/)
  assert.match(copy, /共 41 个进程/)
  assert.match(copy, /占得最多：node ×30 1\.5 GB、pi 79 MB/)
})

test('process and disk fuses say which limit broke', () => {
  assert.match(limitCopyOf({ kind: 'processes', limit: 128 }), /进程数超过上限（128）/)
  assert.match(limitCopyOf({ kind: 'disk', limitMb: 2048 }), /写到磁盘的量超过上限（2048 MB）/)
})

test('an unknown fuse does not invent a sentence', () => {
  assert.equal(limitCopyOf(null), '')
  assert.equal(limitCopyOf({ kind: 'something-else' }), '')
  // 缺字段时只写已知的那几句，不补想象。
  assert.match(limitCopyOf({ kind: 'memory', limitMb: 2048 }), /内存上限（2048 MB）/)
  assert.doesNotMatch(limitCopyOf({ kind: 'memory', limitMb: 2048 }), /量到/)
})
