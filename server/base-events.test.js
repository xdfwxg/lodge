// 基座事件流的连接生命周期：断了要退避、关掉要把 socket 还回去。
// 真实现场：一次半小时的会话攒了 800 多个 CLOSED socket，最后把 Lodge 的监听挤死。
import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { createBaseClient } from './base.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const sockets = () => process.getActiveResourcesInfo().filter(item => item === 'TCPSocketWrap').length

const listen = server => new Promise(resolve => {
  server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`))
})

test('a broken event stream is retried with backoff, not in a tight loop', async () => {
  let attempts = 0
  const server = http.createServer((request, response) => {
    attempts += 1
    // 连接一开始就断：模拟基座忙、重启或被掐断。
    response.destroy()
  })
  const baseUrl = await listen(server)
  const client = createBaseClient({ baseUrl })
  const controller = new AbortController()
  try {
    // 不看固定墙钟窗口（机器忙时 sleep 会被拉长，次数跟着变）：看第 4 次重连用了多久。
    // 退避是 40/80/160ms，第 4 次约 280ms；固定 20ms 重试只要 60ms 左右。
    const startedAt = Date.now()
    void client.watchEvents({ signal: controller.signal, retryMs: 20, onState: () => {} })
    const deadline = startedAt + 10_000
    while (attempts < 4 && Date.now() < deadline) await sleep(10)
    const elapsed = Date.now() - startedAt
    assert.ok(attempts >= 4, `断了要重连：10 秒只试了 ${attempts} 次`)
    assert.ok(elapsed >= 200, `重连太密：第 4 次只用了 ${elapsed}ms`)
  } finally {
    controller.abort()
    server.closeAllConnections?.()
    server.close()
  }
})

// 基座的真实协议：hello 是带事件名的一帧（`event: hello`），没有 id。
// 客户端靠这个名字认出它、读 resumed；其余帧才是业务帧。
const helloBlock = (resumed, cursor = 'stream-1:9') => `event: hello\ndata: ${JSON.stringify({ kind: 'hello', cursor, resumed })}\n\n`

test('a named hello says whether the cursor was honoured and is not handed to rooms', async () => {
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.write(helloBlock(false))
    response.write('data: {"kind":"group","group":{"id":"g1","threadId":"thread-1"}}\n\n')
  })
  const baseUrl = await listen(server)
  const client = createBaseClient({ baseUrl })
  const controller = new AbortController()
  const frames = []
  const states = []
  const hellos = []
  void client.watchEvents({
    signal: controller.signal,
    retryMs: 20,
    since: 'stream-1:9',
    onHello: hello => hellos.push(hello),
    onState: state => states.push(state),
    onFrame: frame => frames.push(frame),
  })
  // 等真值到齐：固定 100ms 在机器忙的时候不够，读流本身就要花时间。
  const deadline = Date.now() + 5_000
  while ((frames.length === 0 || hellos.length === 0 || states.length === 0) && Date.now() < deadline) {
    await sleep(20)
  }
  controller.abort()
  server.closeAllConnections?.()
  server.close()
  assert.deepEqual(frames, [{ kind: 'group', group: { id: 'g1', threadId: 'thread-1' } }], 'hello 不进房间的事件流')
  assert.equal(hellos.length, 1)
  assert.equal(hellos[0].resumed, false, '基座没接住游标，客户端要能知道')
  assert.equal(states[0].connected, true)
  assert.equal(states[0].resumed, false, '“已连接”带着续传的结论，调用方不用自己猜')
})

test('a clean stream end is reported as a disconnect, not silently ignored', async () => {
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.write(helloBlock(true))
    response.end()
  })
  const baseUrl = await listen(server)
  const client = createBaseClient({ baseUrl })
  const controller = new AbortController()
  const states = []
  void client.watchEvents({ signal: controller.signal, retryMs: 5_000, onState: state => states.push(state) })
  const deadline = Date.now() + 5_000
  while (!states.some(state => state.connected === false) && Date.now() < deadline) {
    await sleep(20)
  }
  controller.abort()
  server.closeAllConnections?.()
  server.close()
  assert.ok(states.some(state => state.connected === false), '基座干净地关掉连接也是断开')
})

test('a frame off the contract is reported and the stream keeps going', async () => {
  // 接缝的形状在客户端一次校验：坏帧留一条事实，后面的好帧照常送到房间。
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.write(helloBlock(false))
    response.write('data: {"kind":"ready"}\n\n')
    response.write('data: {"kind":"group","group":{"id":"g1","threadId":"thread-1"}}\n\n')
  })
  const baseUrl = await listen(server)
  const client = createBaseClient({ baseUrl })
  const controller = new AbortController()
  const frames = []
  const errors = []
  void client.watchEvents({
    signal: controller.signal,
    retryMs: 20,
    onFrame: frame => frames.push(frame),
    onFrameError: error => errors.push(error),
  })
  // 等事实到齐再断言：固定 100ms 在机器忙的时候不够，读流本身就要花时间。
  const deadline = Date.now() + 5_000
  while (
    (frames.length === 0 || !errors.some(error => error.kind === 'contract')) &&
    Date.now() < deadline
  ) {
    await sleep(20)
  }
  controller.abort()
  server.closeAllConnections?.()
  server.close()
  assert.deepEqual(frames, [{ kind: 'group', group: { id: 'g1', threadId: 'thread-1' } }])
  assert.equal(errors.some(error => error.kind === 'contract'), true)
})

test('aborting the watch releases the connection instead of leaking it', async () => {
  let accepted = 0
  let closed = 0
  const server = http.createServer((request, response) => {
    accepted += 1
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.write(helloBlock(false))
    response.write('data: {"kind":"group","group":{"id":"g1","threadId":"thread-1"}}\n\n')
    request.on('close', () => { closed += 1 })
  })
  const baseUrl = await listen(server)
  const client = createBaseClient({ baseUrl })
  const controller = new AbortController()
  let frames = 0
  try {
    void client.watchEvents({ signal: controller.signal, retryMs: 20, onFrame: () => { frames += 1 } })
    const frameDeadline = Date.now() + 5_000
    while (frames === 0 && Date.now() < frameDeadline) await sleep(20)
    assert.ok(frames >= 1, '先收到一帧')
    const before = sockets()
    controller.abort()
    const closeDeadline = Date.now() + 5_000
    while (closed < accepted && Date.now() < closeDeadline) await sleep(20)
    assert.equal(closed, accepted, '取消之后服务端看到每条连接都关了')
    assert.ok(sockets() <= before, `取消之后 socket 没有减少：${before} → ${sockets()}`)
  } finally {
    server.closeAllConnections?.()
    server.close()
  }
})
