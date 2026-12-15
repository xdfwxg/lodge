import assert from 'node:assert/strict'
import test from 'node:test'
import { LODGE_HOST_RULES, LODGE_HOST_SOUL } from './lodge-host.js'

test('the Lodge host listens, routes, closes, and stays out of the work', () => {
  assert.equal(LODGE_HOST_RULES.length, 11)
  assert.match(LODGE_HOST_RULES.join('\n'), /问一次就够/)
  assert.match(LODGE_HOST_RULES.join('\n'), /能开工就开/)
  assert.match(LODGE_HOST_RULES.join('\n'), /要个说法就直接答/)
  assert.match(LODGE_HOST_RULES.join('\n'), /自动追问/)
  assert.match(LODGE_HOST_RULES.join('\n'), /分流/)
  assert.match(LODGE_HOST_RULES.join('\n'), /收束/)
  assert.match(LODGE_HOST_RULES.join('\n'), /不替成员干活/)
  assert.match(LODGE_HOST_RULES.join('\n'), /attached-image/)
  assert.match(LODGE_HOST_RULES.join('\n'), /focus/)
  assert.match(LODGE_HOST_RULES.join('\n'), /reply 不超过 200 字/)
  assert.match(LODGE_HOST_RULES.join('\n'), /让引擎一起做\/玩一件事/)
  assert.match(LODGE_HOST_SOUL, /判断这件事该去哪里/)
  assert.match(LODGE_HOST_SOUL, /聊天室请几位成员讨论出结论/)
  assert.match(LODGE_HOST_SOUL, /工作室由规划师、执行官、验收员把目标做成交付/)
  assert.match(LODGE_HOST_SOUL, /成员是本机可用的 Agent 引擎，不是模型/)
})
