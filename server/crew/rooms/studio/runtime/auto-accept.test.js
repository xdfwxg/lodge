import assert from 'node:assert/strict'
import test from 'node:test'
import { autoAcceptStageOf, createStudioAutoAcceptor } from './auto-accept.js'

const room = (over = {}) => ({
  id: 'room-1',
  roomType: 'studio',
  state: 'active',
  demo: false,
  needsYou: { kind: 'signoff', stage: 1 },
  ...over,
})

test('only a working studio waiting for signoff is auto-accepted', () => {
  assert.equal(autoAcceptStageOf(room()), 1)
  assert.equal(autoAcceptStageOf(room({ roomType: 'chat' })), null)
  assert.equal(autoAcceptStageOf(room({ state: 'paused' })), null)
  assert.equal(autoAcceptStageOf(room({ demo: true })), null)
  assert.equal(autoAcceptStageOf(room({ needsYou: null })), null)
  assert.equal(autoAcceptStageOf(room({ needsYou: { kind: 'decision', stage: 1 } })), null)
  assert.equal(autoAcceptStageOf(room({ needsYou: { kind: 'signoff', stage: '1' } })), null)
  // 已经落了停因就不是在等签收；旧快照也不能再触发一次确认。
  assert.equal(autoAcceptStageOf(room({ blocked: { stage: 1, reason: 'completion' } })), null)
})

test('the same room and stage is confirmed once', async () => {
  const accepted = []
  const acceptor = createStudioAutoAcceptor({
    accept: async (target, stage) => { accepted.push([target.id, stage]) },
  })
  assert.equal(acceptor.accept(room()), true)
  assert.equal(acceptor.accept(room()), false)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(accepted, [['room-1', 1]])
})

test('a confirmation failure goes to the error handler', async () => {
  const errors = []
  const acceptor = createStudioAutoAcceptor({
    accept: async () => { throw new Error('确认失败') },
    onError: (target, stage, error) => errors.push([target.id, stage, error.message]),
  })
  acceptor.accept(room())
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(errors, [['room-1', 1, '确认失败']])
})

test('a failed confirmation can be retried on the next state change', async () => {
  let calls = 0
  const acceptor = createStudioAutoAcceptor({
    accept: async () => {
      calls += 1
      if (calls === 1) throw new Error('先失败')
    },
    onError: () => {},
  })
  acceptor.accept(room())
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(acceptor.accept(room()), true)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 2)
})
