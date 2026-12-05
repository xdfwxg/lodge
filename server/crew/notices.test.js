import assert from 'node:assert/strict'
import test from 'node:test'
import { systemNotice } from './notices.js'

const capture = () => {
  let message = null
  return {
    store: { appendMessage: (roomId, value) => (message = value) },
    read: () => message,
  }
}

test('a retry or reconnect notice stays visible as a quiet status', () => {
  const fake = capture()
  systemNotice({ store: fake.store, roomId: 'r', text: '连接还没接上；稍后重试会自动连上。' })
  assert.equal(fake.read().meta.kind, 'notice')
  assert.equal(fake.read().meta.show, true)
})

test('background advice stays out of the timeline because the caller says so', () => {
  const fake = capture()
  systemNotice({ store: fake.store, roomId: 'r', text: '影子评审这次没取到；验收不受影响。', show: false })
  assert.equal(fake.read().meta.show, false)
})

test('visibility comes from the caller, not from words in the copy', () => {
  // 文案里没有任何“待处理/重试”这类词，但这是用户动作失败：默认可见。
  const fake = capture()
  systemNotice({ store: fake.store, roomId: 'r', text: '继续没有成功。' })
  assert.equal(fake.read().meta.show, true)
  // 反过来，文案像故障也可以由调用方明确归到账本。
  systemNotice({ store: fake.store, roomId: 'r', text: '连接断了。', show: false })
  assert.equal(fake.read().meta.show, false)
})

test('caller metadata cannot turn a notice back into an invisible message', () => {
  const fake = capture()
  systemNotice({ store: fake.store, roomId: 'r', text: '验收要求没改成。', meta: { kind: 'amend_failed', show: false } })
  assert.equal(fake.read().meta.kind, 'notice')
  assert.equal(fake.read().meta.show, true, 'use the show argument, not meta, to hide')
  assert.equal(fake.read().meta.amendFailed, undefined)
})

test('a failure that needs the user is visible and keeps the raw detail out of the line', () => {
  const fake = capture()
  systemNotice({ store: fake.store, roomId: 'r', text: '重做没能开始；待处理。', error: new Error('boom') })
  assert.equal(fake.read().meta.show, true)
  assert.equal(fake.read().text, '重做没能开始；待处理。')
  assert.equal(fake.read().meta.detail, 'boom')
})
