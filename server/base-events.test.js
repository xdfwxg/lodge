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
  void client.watchEvents({ signal: controller.signal, retryMs: 20, onState: () => {} })
  await sleep(600)
  controller.abort()
  await sleep(50)
  server.closeAllConnections?.()
  server.close()
  // 固定 20ms 重试会撞出 30 次以上；退避后 600ms 内只该有几次。
  assert.ok(attempts <= 8, `重连太密：600ms 里试了 ${attempts} 次`)
  assert.ok(attempts >= 2, '断了还是要重连')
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
  await sleep(100)
  controller.abort()
  assert.deepEqual(frames, [{ kind: 'group', group: { id: 'g1', threadId: 'thread-1' } }], 'hello 不进房间的事件流')
  assert.equal(hellos.length, 1)
  assert.equal(hellos[0].resumed, false, '基座没接住游标，客户端要能知道')
  assert.equal(states[0].connected, true)
  assert.equal(states[0].resumed, false, '“已连接”带着续传的结论，调用方不用自己猜')
  server.closeAllConnections?.()
  server.close()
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
  await sleep(150)
  controller.abort()
  assert.ok(states.some(state => state.connected === false), '基座干净地关掉连接也是断开')
  server.closeAllConnections?.()
  server.close()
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
  await sleep(100)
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
  void client.watchEvents({ signal: controller.signal, retryMs: 20, onFrame: () => { frames += 1 } })
  await sleep(100)
  assert.ok(frames >= 1, '先收到一帧')
  const before = sockets()
  controller.abort()
  await sleep(200)
  assert.equal(closed, accepted, '取消之后服务端看到每条连接都关了')
  assert.ok(sockets() <= before, `取消之后 socket 没有减少：${before} → ${sockets()}`)
  server.closeAllConnections?.()
  server.close()
})
