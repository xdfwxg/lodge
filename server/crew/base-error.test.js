import assert from 'node:assert/strict'
import test from 'node:test'
import { isBusyRefusal, plainRuntimeError } from './base-error.js'

test('base errors become plain Chinese reasons', () => {
  assert.equal(
    plainRuntimeError(new Error('base 409 /api/groups/x: {"error":"this channel is working or waiting on you — finish that turn first"}')),
    '房间正在做事，等这一轮结束再试',
  )
  assert.equal(plainRuntimeError(new Error('base 403: forbidden: this change must come from the desktop app or a paired device')), '这个 Lodge 服务属于另一个桌面应用，当前 Lodge 不能改它')
  assert.equal(plainRuntimeError(new Error('base 401 unauthorized')), 'Agent 没有登录，先登录再试')
  assert.equal(plainRuntimeError(new Error('base 403 /api/bots')), 'Lodge 服务没有接受这次操作；这一步先停在这里')
  // 边界拒绝是永久事实：说位置不对，不说“稍后再试”。
  assert.equal(
    plainRuntimeError(new Error('base 403 /api/sandbox/git: {"error":"路径 指到了声明根外：/x；允许的根：/tmp"}')),
    '这个位置不在允许的工作文件夹里；这一步先停在这里',
  )
  // 服务自己给了中文原因，就照它说，不按状态码再猜一遍。
  assert.equal(plainRuntimeError(new Error('base 400 /api/bots: {"error":"没有这个成员"}')), '没有这个成员')
  assert.equal(plainRuntimeError(new Error('base 404 /api/groups/x')), 'Lodge 服务里找不到对应的记录')
  assert.match(
    plainRuntimeError(new Error('base 404 /api/bots/x/skills-library: {"error":"skills library is not enabled"}')),
    /还没有开技能/,
  )
  assert.equal(plainRuntimeError(new Error('base 409 /api/bots: {"error":"this workspace is limited to 100 bots"}')), '成员名额已满（100 个）；先删掉不用的旧房间再建新房')
  assert.equal(plainRuntimeError(new Error('fetch failed')), 'Lodge 服务没有响应，稍后再试')
})

test('unknown errors keep their own message', () => {
  assert.equal(plainRuntimeError(new Error('磁盘满了')), '磁盘满了')
})

test('only a running turn counts as busy; other 409 conflicts keep their real reason', () => {
  assert.equal(isBusyRefusal(Object.assign(new Error('base 409 /api/groups/x: {"error":"这一轮还在跑；先等它结束"}'), { status: 409 })), true)
  assert.equal(isBusyRefusal(Object.assign(new Error('base 409 /api/groups/x: busy'), { status: 409 })), true)
  assert.equal(isBusyRefusal(Object.assign(new Error('base 409 /api/groups/x: {"error":"基座自检没通过：找不到 pi 可执行文件；先修好再开回合"}'), { status: 409 })), false)
  assert.equal(isBusyRefusal(Object.assign(new Error('base 409 /api/groups/x: {"error":"这个成员被叫停了；先继续，再派任务"}'), { status: 409 })), false)
  assert.equal(isBusyRefusal(new Error('这一轮还在跑')), false)
})
