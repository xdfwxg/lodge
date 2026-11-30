import assert from 'node:assert/strict'
import test from 'node:test'
import { createEngine } from './engine.js'
import { waitFor } from './test-wait.js'

// 每间房、每条成员线程各开一条 SSE 的年代已经过去：整个 Lodge 到基座只有一条流，
// 按线程扇出。这里用假客户端确认“两个订阅只开一次连接”，并且帧送到对的人手里。
const fakeClient = () => {
  const calls = []
  let handlers = null
  return {
    calls,
    client: {
      watchEvents: async options => {
        calls.push(options)
        handlers = options
        await new Promise(resolve => options.signal?.addEventListener?.('abort', resolve, { once: true }))
      },
      instances: async () => [],
      features: async () => ({ skillsLibrary: false }),
      health: async () => ({ ok: true }),
    },
    push: frame => handlers?.onFrame?.(frame),
    hello: payload => handlers?.onHello?.(payload),
  }
}

// 上次读到哪，由外面给：测试不该读工作目录里的真实游标。
const cursorAt = value => ({ read: () => value, remember: () => {} })

const frame = (threadId, text, id) => ({
  kind: 'message',
  threadId,
  message: { id, role: 'agent', text },
})

test('two room subscriptions share one base stream and get only their own frames', async () => {
  const fake = fakeClient()
  const engine = createEngine({ client: fake.client })
  const a = []
  const b = []
  const stopA = engine.subscribe({ roomId: 'room-a', sessionRef: 'thread-a', onEvent: event => a.push(event) })
  const stopB = engine.subscribe({ roomId: 'room-b', sessionRef: 'thread-b', onEvent: event => b.push(event) })
  // 连接开在合并窗口之后：两次订阅在窗口内到达，只开一条。
  await waitFor(() => fake.calls.length > 0)
  assert.equal(fake.calls.length, 1, `两次订阅合成一条连接，实际 ${fake.calls.length}`)
  assert.deepEqual(fake.calls.at(-1).threads, ['thread-a', 'thread-b'], '基座只送订阅了的线程')

  fake.push(frame('thread-a', '给 A 的话', 'm-a'))
  fake.push(frame('thread-b', '给 B 的话', 'm-b'))
  assert.deepEqual(a.map(event => event.message?.text).filter(Boolean), ['给 A 的话'])
  assert.deepEqual(b.map(event => event.message?.text).filter(Boolean), ['给 B 的话'])

  stopA()
  stopB()
})

test('one reconnect is one gap: every room hears it, all carrying the same identity', async () => {
  const fake = fakeClient()
  const engine = createEngine({ client: fake.client, cursor: cursorAt('stream-1:39') })
  const gaps = { a: [], b: [] }
  engine.subscribe({ roomId: 'room-a', sessionRef: 'thread-a', onEvent: () => {}, onGap: gap => gaps.a.push(gap) })
  engine.subscribe({ roomId: 'room-b', sessionRef: 'thread-b', onEvent: () => {}, onGap: gap => gaps.b.push(gap) })
  await waitFor(() => fake.calls.length > 0)
  // 基座换了实例，接不住旧游标：hello 说没续上，并给出自己的游标。
  fake.hello({ kind: 'hello', cursor: 'stream-2:40', resumed: false })
  assert.equal(gaps.a.length, 1)
  assert.equal(gaps.b.length, 1)
  assert.equal(gaps.a[0].gapId, 'base.gap:stream-2:40', '同一次缺口只能有一个身份')
  assert.equal(gaps.b[0].gapId, gaps.a[0].gapId, '两间房记的是同一次缺口')
  // 续上了就不是缺口。
  fake.hello({ kind: 'hello', cursor: 'stream-2:41', resumed: true })
  assert.equal(gaps.a.length, 1)
})
