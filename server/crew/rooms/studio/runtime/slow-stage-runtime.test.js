import assert from 'node:assert/strict'
import test from 'node:test'
import { createStudioRuntime } from './runtime.js'

test('a slow stage writes one notice and stays quiet after that', () => {
  const room = {
    id: 'room-slow',
    state: 'active',
    members: [],
    stages: [{ title: '实现', kind: 'deliverable', state: 'active', activatedAt: Date.now() - 9 * 60_000 }],
  }
  const messages = []
  const store = {
    readRoom: () => room,
    readMessages: () => messages,
    appendMessage: (roomId, message) => {
      const saved = { id: `m${messages.length + 1}`, ...message, meta: { ...(message.meta ?? {}) } }
      messages.push(saved)
      return saved
    },
    appendEvent: () => {},
  }
  const runtime = createStudioRuntime({
    store,
    engine: {},
    emit: () => {},
    ports: {},
    approvals: {},
    refreshRoom: () => {},
  })
  assert.equal(runtime.checkSlow({}, room), true)
  assert.equal(messages.length, 1)
  assert.match(messages[0].text, /比预期慢/)
  assert.match(messages[0].text, /继续等/)
  // 同一阶段只报一次：下一条拍再问，不再写。
  assert.equal(runtime.checkSlow({}, room), false)
  assert.equal(messages.length, 1)
})
