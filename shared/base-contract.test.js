import assert from 'node:assert/strict'
import test from 'node:test'
import { BASE_FRAME_KINDS, formatBaseCursor, frameIssue, frameThread, helloOf, isBaseFrame, parseBaseCursor } from './base-contract.js'

test('every frame the base emits carries the field that routes it', () => {
  assert.deepEqual(BASE_FRAME_KINDS, ['message', 'runtime', 'group'])
  const frames = [
    { kind: 'message', threadId: 't1', message: { id: 'm1' } },
    { kind: 'runtime', event: { threadId: 't1', type: 'content.delta' } },
    { kind: 'group', group: { id: 'g1', threadId: 't1' } },
  ]
  for (const frame of frames) {
    assert.equal(frameIssue(frame), null, JSON.stringify(frame))
    assert.equal(frameThread(frame), 't1')
  }
})

test('a frame missing its routing fields is named, not guessed at', () => {
  assert.equal(frameIssue(null), 'not-an-object')
  assert.equal(frameIssue('message'), 'not-an-object')
  assert.equal(frameIssue([]), 'not-an-object')
  // 旧基座的历史种类不再认：认了它，就要为一条不存在的帧维持一套分支。
  assert.equal(frameIssue({ kind: 'message.patch', threadId: 't', message: { id: 'm' } }), 'unknown-kind')
  assert.equal(frameIssue({ kind: 'message', threadId: 't' }), 'message-missing-id')
  assert.equal(frameIssue({ kind: 'runtime', event: { threadId: 't' } }), 'runtime-missing-type')
  assert.equal(frameIssue({ kind: 'group', group: { threadId: 't' } }), 'group-missing-id')
  assert.equal(frameIssue({ kind: 'message', message: { id: 'm' } }), 'missing-thread')
})

test('the validator never throws on whatever the wire carries', () => {
  // 接缝要能吞下任意字节解析出来的东西：坏帧记事实、继续读，不能把整条流带崩。
  const adversarial = [
    '', 'x', '{', 'null', '[]', '{"kind":"message"}', '{"kind":123}', '{"kind":"message","threadId":5}',
    JSON.stringify({ kind: 'group', group: { id: '写', threadId: '线程-1' } }),
    JSON.stringify({ kind: 'runtime', event: { threadId: 't', type: '写' } }),
    'a'.repeat(100_000),
    '写'.repeat(50_000),
  ]
  for (const raw of adversarial) {
    let value = raw
    try { value = JSON.parse(raw) } catch {}
    assert.doesNotThrow(() => frameIssue(value))
    assert.doesNotThrow(() => frameThread(value))
    assert.doesNotThrow(() => isBaseFrame(value))
    assert.doesNotThrow(() => helloOf(value))
  }
})

test('hello is a named shape, and what is not hello is not accepted as one', () => {
  assert.deepEqual(helloOf({ kind: 'hello', cursor: 's:9', resumed: false }), { cursor: 's:9', resumed: false })
  assert.deepEqual(helloOf({ kind: 'hello' }), { cursor: null, resumed: false })
  assert.equal(helloOf({ kind: 'message', threadId: 't' }), null)
  assert.equal(helloOf('hello'), null)
  // resumed 只认布尔真：字符串 "true" 不算“接上了”。
  assert.equal(helloOf({ kind: 'hello', resumed: 'true' }).resumed, false)
})

test('a cursor is parsed and formatted by one rule', () => {
  assert.deepEqual(parseBaseCursor('stream-1:42'), { streamId: 'stream-1', seq: 42 })
  assert.equal(parseBaseCursor('stream-1'), null)
  assert.equal(parseBaseCursor(':42'), null)
  assert.equal(parseBaseCursor('stream:'), null)
  assert.equal(parseBaseCursor('stream:4x'), null)
  assert.equal(parseBaseCursor(''), null)
  assert.equal(formatBaseCursor({ streamId: 'stream-1', seq: 42 }), 'stream-1:42')
  assert.equal(formatBaseCursor({ streamId: 'bad:id', seq: 1 }), null)
  assert.equal(formatBaseCursor({ streamId: 's', seq: -1 }), null)
  // 往返一致：Rust 发的格式和这里读到的一样。
  assert.deepEqual(parseBaseCursor(formatBaseCursor(parseBaseCursor('s-9:7'))), { streamId: 's-9', seq: 7 })
})
