import assert from 'node:assert/strict'
import test from 'node:test'
import { makeRoom, fakeStore } from './live-turn-fixtures.test.js'
import { createLiveTurns } from './turns.js'

const withClaims = store => {
  const claims = new Set()
  store.claimFrame = (_roomId, key) => {
    if (claims.has(key)) return false
    claims.add(key)
    return true
  }
  store.hasFrameClaim = (_roomId, key) => claims.has(key)
  store.claims = claims
  return store
}

const turnsFor = store => createLiveTurns({
  store,
  roomId: 'room-1',
  emit: () => {},
  sendToMember: async () => ({ messageId: null }),
  commands: { run: async () => ({}) },
  files: { exists: () => false, read: () => Buffer.from('') },
})

test('a turn that died after claiming but before capture is visible and not marked captured', async () => {
  const store = withClaims(fakeStore(makeRoom()))
  // 模拟上一进程：已经领了这一回合，但效果没做完。
  store.claimFrame('room-1', 'turn:t-crash')
  const turns = turnsFor(store)
  await turns.captureTurn({ turnId: 't-crash', reply: 'done', toolCalls: 1 }, 'bot-exec')
  assert.ok(store.events.some(event => event.type === 'turn.capture_incomplete'))
  assert.ok(store.messages.some(message => /上一回合的处理没有做完/.test(message.text ?? '')))
  assert.equal(store.hasFrameClaim('room-1', 'turn:captured:t-crash'), false)

  // 重放只报一次，不把半套效果重跑成两套。
  await turns.captureTurn({ turnId: 't-crash', reply: 'done', toolCalls: 1 }, 'bot-exec')
  assert.equal(store.events.filter(event => event.type === 'turn.capture_incomplete').length, 1)
})

test('a normally captured turn writes its completion marker', async () => {
  const room = makeRoom({ stages: [{ title: 'impl', kind: 'deliverable', state: 'active', activatedAt: 100_000 }] })
  const store = withClaims(fakeStore(room))
  const turns = turnsFor(store)
  await turns.captureTurn({ turnId: 't-stale', at: 1_000, durationMs: 10, reply: '旧回合', toolCalls: 1 }, 'bot-exec')
  assert.equal(store.hasFrameClaim('room-1', 'turn:captured:t-stale'), true)
})
