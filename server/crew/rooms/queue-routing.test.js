import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const sourceOf = path => readFileSync(new URL(path, import.meta.url), 'utf8')

// 系统投递的队列种类是跨房型的：谁处理它只能有一处。
// 放回某一个房型里，换房型就会重试到死信（聊天室以后也会用到系统投递）。
test('a queued system delivery is handled by the live layer, not by one room type', () => {
  assert.match(sourceOf('./live/live.js'), /event\.kind === 'member\.deliver'/)
  assert.doesNotMatch(sourceOf('./chat/runtime.js'), /member\.deliver/)
  assert.doesNotMatch(sourceOf('./studio/runtime/runtime.js'), /member\.deliver/)
})
