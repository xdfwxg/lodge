import assert from 'node:assert/strict'
import test from 'node:test'
import { runSandboxSelfCheck } from './engine-selfcheck.js'

const stub = ({ messages = [], failCreate = false } = {}) => {
  const calls = { deleted: [], created: 0 }
  return {
    calls,
    createMemberBot: async () => {
      if (failCreate) throw new Error('引擎起不来')
      calls.created += 1
      return { id: 'bot-1' }
    },
    createRoom: async () => ({ id: 'room-1', sessionRef: 'thread-1' }),
    sendTurn: async () => ({ accepted: true }),
    history: async () => ({ messages }),
    deleteRoom: async id => { calls.deleted.push(`room:${id}`) },
    deleteMemberBot: async id => { calls.deleted.push(`bot:${id}`) },
  }
}

test('a completed turn is the self-check result and the scratch room is cleaned up', async () => {
  const engine = stub({ messages: [{ kind: 'turn', turn: { stopReason: 'completed', reply: 'OK' } }] })
  const result = await runSandboxSelfCheck({ engine, instance: { id: 'pi', name: 'Pi', capabilities: {} } })
  assert.equal(result.status, 'passed')
  assert.deepEqual(engine.calls.deleted.sort(), ['bot:bot-1', 'room:room-1'])
})

test('a last completed turn skips the model call entirely', async () => {
  const engine = stub()
  const result = await runSandboxSelfCheck({
    engine,
    instance: { id: 'pi', lastTurn: { outcome: 'completed' } },
  })
  assert.equal(result.status, 'passed')
  assert.equal(result.cached, true)
  assert.equal(engine.calls.created, 0)
})

test('an engine that cannot start is failed, not seated', async () => {
  const engine = stub({ failCreate: true })
  const result = await runSandboxSelfCheck({ engine, instance: { id: 'codex', name: 'Codex' } })
  assert.equal(result.status, 'failed')
  assert.match(result.reason, /起不来/)
})

test('a turn that never finishes is failed and still cleaned up', async () => {
  const engine = stub({ messages: [] })
  const result = await runSandboxSelfCheck({ engine, instance: { id: 'pi' }, timeoutMs: 60 })
  assert.equal(result.status, 'failed')
  assert.match(result.reason, /没有结束/)
  assert.deepEqual(engine.calls.deleted.sort(), ['bot:bot-1', 'room:room-1'])
})
