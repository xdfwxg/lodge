import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { createListenerWatch, listenFailureText, rebuildOnce } from './listener-watch.js'

test('a listener that stops accepting connections is reported once, not on every tick', async () => {
  const logs = []
  let lost = 0
  const watch = createListenerWatch({
    port: 8788,
    probe: async () => false,
    failures: 2,
    onLost: () => { lost += 1 },
    log: message => logs.push(message),
  })
  await watch.tick()
  assert.equal(lost, 0, '一次失败可能是抖动')
  await watch.tick()
  assert.equal(lost, 1)
  await watch.tick()
  assert.equal(lost, 1, '报过就不再重复叫人')
  assert.match(logs[0], /监听没了/)
})

test('one good connection resets the count', async () => {
  let ok = false
  let lost = 0
  const watch = createListenerWatch({
    port: 8788,
    probe: async () => ok,
    failures: 2,
    onLost: () => { lost += 1 },
    log: () => {},
  })
  await watch.tick()
  assert.equal(watch.misses, 1)
  ok = true
  await watch.tick()
  assert.equal(watch.misses, 0)
  ok = false
  await watch.tick()
  assert.equal(lost, 0)
})

test('a probe that throws counts as a miss instead of crashing the watcher', async () => {
  let lost = 0
  const watch = createListenerWatch({
    port: 8788,
    probe: async () => { throw new Error('boom') },
    failures: 1,
    onLost: () => { lost += 1 },
    log: () => {},
  })
  await watch.tick()
  assert.equal(lost, 1)
})

test('stop ends the watch: no more checks after shutdown', async () => {
  let probes = 0
  let lost = 0
  const watch = createListenerWatch({
    port: 8788,
    probe: async () => { probes += 1; return false },
    failures: 1,
    onLost: () => { lost += 1 },
    log: () => {},
  })
  watch.stop()
  await watch.tick()
  assert.equal(probes, 0)
  assert.equal(lost, 0)
})


test('after a successful rebuild the watcher starts counting from zero again', async () => {
  let probes = 0
  let lost = 0
  const watch = createListenerWatch({
    port: 8788,
    probe: async () => { probes += 1; return false },
    failures: 1,
    onLost: () => { lost += 1 },
    log: () => {},
  })
  await watch.tick()
  assert.equal(lost, 1)
  watch.reset()
  await watch.tick()
  assert.equal(lost, 2, '重建之后再出事要能再叫人，不能一直沉默')
  assert.equal(probes, 2)
})


test('a port already taken is reported at once, not as an uncaught server error', async () => {
  // 端口被占用时 listen 不抛错，而是异步发 'error'；不接住它就会等到超时，
  // 或者把错误交给入口的 handler 走成整进程退出。
  const taken = Object.assign(new EventEmitter(), {
    close: () => {},
    listen: () => { setImmediate(() => taken.emit('error', new Error('EADDRINUSE'))) },
  })
  const startedAt = Date.now()
  const built = await rebuildOnce({ createServer: () => taken, port: 8788, timeoutMs: 5_000 })
  assert.equal(built.ok, false)
  assert.match(built.error, /EADDRINUSE/)
  assert.ok(Date.now() - startedAt < 2_000, '端口占用要马上报出来，不靠超时')
})

test('live event streams do not block the rebuild, and the new port takes requests', async () => {
  // 真故障现场：Node 说自己在听，内核里已经没有 LISTEN，旧的 SSE 连接还挂着。
  // 调用方的顺序是先断旧连接、关旧 server，再造一个新的；这里锁住这条真实路径。
  const http = await import('node:http')
  const handler = (_req, res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('retry: 2000\n\n') }
  const port = 23000 + Math.floor(Math.random() * 200)
  const first = http.createServer(handler)
  await new Promise(resolve => first.listen(port, '127.0.0.1', resolve))
  const stream = await new Promise((resolve, reject) => {
    const request = http.get({ host: '127.0.0.1', port, path: '/api/events' }, resolve)
    request.on('error', reject)
  })
  first.closeAllConnections?.()
  await new Promise(resolve => first.close(resolve))
  stream.destroy()

  const built = await rebuildOnce({ createServer: () => http.createServer(handler), port, timeoutMs: 2_000 })
  assert.equal(built.ok, true, '挂着的旧连接不能挡住换一个新的 server')
  const response = await fetch(`http://127.0.0.1:${port}/api/events`).catch(() => null)
  assert.ok(response !== null, '重建后端口要能接新请求')
  response.destroy?.()
  const rebuilt = built.server
  rebuilt.closeAllConnections?.()
  await new Promise(resolve => rebuilt.close(resolve))
})

test('rebuild makes a fresh server instead of reusing the broken handle', async () => {
  const calls = []
  const made = []
  const factory = () => {
    const next = Object.assign(new EventEmitter(), {
      close: () => { calls.push('close') },
      listen: (port, host, callback) => {
        calls.push(`listen:${port}:${host}`)
        callback()
      },
    })
    made.push(next)
    return next
  }
  const built = await rebuildOnce({ createServer: factory, port: 8788, verify: async () => true })
  assert.equal(built.ok, true)
  assert.equal(built.server, made[0], '成功时交回新的 server 对象')
  assert.deepEqual(calls, ['listen:8788:127.0.0.1'])

  // 自连不通：不算成功，新 server 立刻关掉，交给调用方决定退出。
  const failedCalls = []
  const failed = await rebuildOnce({
    createServer: () => Object.assign(new EventEmitter(), {
      close: () => { failedCalls.push('close') },
      listen: (_port, _host, callback) => { callback() },
    }),
    port: 8788,
    verify: async () => false,
  })
  assert.equal(failed.ok, false)
  assert.match(failed.error, /自连/)
  assert.deepEqual(failedCalls, ['close'])
})

test('a rebuild that cannot listen reports the reason instead of throwing', async () => {
  const built = await rebuildOnce({
    createServer: () => Object.assign(new EventEmitter(), {
      close: () => {},
      listen: () => { throw Object.assign(new Error('listen EADDRINUSE'), { code: 'EADDRINUSE' }) },
    }),
    port: 8788,
    verify: async () => true,
  })
  assert.equal(built.ok, false)
  assert.match(built.error, /EADDRINUSE/)
})

test('a busy port says how to change it instead of naming the syscall', () => {
  const busy = Object.assign(new Error('listen EADDRINUSE: address already in use 127.0.0.1:8787'), { code: 'EADDRINUSE' })
  const text = listenFailureText(busy, 8787)
  assert.match(text, /端口 8787 已被占用/)
  assert.match(text, /CREW_PORT=8788/)
  assert.doesNotMatch(text, /EADDRINUSE/)
  // 别的监听错误如实说，不冒充端口冲突。
  assert.match(listenFailureText(new Error('permission denied'), 8787), /permission denied/)
  assert.doesNotMatch(listenFailureText(new Error('permission denied'), 8787), /已被占用/)
})
