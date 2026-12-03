import assert from 'node:assert/strict'
import test from 'node:test'
import { createSupervisorRunner } from './supervisor-runner.js'

class FakeWorker {
  constructor() {
    this.messages = []
    this.handlers = new Map()
    this.terminated = false
  }
  unref() {}
  on(event, handler) { this.handlers.set(event, handler) }
  postMessage(message) { this.messages.push(message) }
  terminate() { this.terminated = true; return Promise.resolve() }
  emit(event, payload) { this.handlers.get(event)?.(payload) }
}

test('the main loop only sends heartbeats and receives facts from the worker', () => {
  const worker = new FakeWorker()
  const facts = []
  const alive = []
  const actions = []
  const runner = createSupervisorRunner({
    workerFactory: () => worker,
    onFact: fact => facts.push(fact),
    onAlive: roomId => alive.push(roomId),
    onAction: fact => actions.push(fact),
  })
  runner.observe('room-1', { turnId: 'turn-1', heartbeat: { modelRequestOpen: true } })
  assert.deepEqual(worker.messages, [{
    type: 'observe',
    roomId: 'room-1',
    event: { turnId: 'turn-1', heartbeat: { modelRequestOpen: true } },
  }])
  worker.emit('message', { type: 'fact', fact: { kind: 'nudge', roomId: 'room-1' } })
  worker.emit('message', { type: 'fact', fact: { kind: 'pause', roomId: 'room-1' } })
  worker.emit('message', { type: 'alive', roomId: 'room-1' })
  assert.deepEqual(facts.map(fact => fact.kind), ['nudge', 'pause'])
  assert.deepEqual(actions.map(fact => fact.kind), ['nudge', 'pause'])
  assert.deepEqual(alive, ['room-1'])

  runner.forget('room-1')
  assert.deepEqual(worker.messages.at(-1), { type: 'forget', roomId: 'room-1' })
  runner.stop()
  assert.equal(worker.terminated, true)
})

test('the worker has its own loop and emits a nudge without the main timer', async () => {
  const fact = await new Promise((resolve, reject) => {
    // 看门人每秒一拍；全套测试并发跑时机器很忙，给足几拍的时间。
    const timer = setTimeout(() => reject(new Error('worker did not emit a nudge')), 10_000)
    const runner = createSupervisorRunner({
      windowMs: 60,
      onFact: received => {
        if (received.kind !== 'nudge') return
        clearTimeout(timer)
        runner.stop()
        resolve(received)
      },
      onError: error => {
        clearTimeout(timer)
        runner.stop()
        reject(error)
      },
    })
    runner.observe('room-1', {
      turnId: 'turn-1',
      heartbeat: {
        startedAt: 0,
        lastOutputAt: 0,
        modelRequestOpen: false,
        toolRunning: false,
        queue: 0,
        remainingMs: 60_000,
      },
    })
  })
  assert.equal(fact.kind, 'nudge')
  assert.equal(fact.roomId, 'room-1')
})
