import assert from 'node:assert/strict'
import test from 'node:test'
import { sessionScopeOf } from './kinds.js'

test('a studio session is scoped to the work round and its epoch', () => {
  const room = { roomType: 'studio', workRound: { id: 'round-1', sessionEpoch: 2 } }
  assert.equal(sessionScopeOf(room), 'studio:round-1:2')
  // 没有 epoch 的旧轮按 0 算；同一个轮内返工仍续跑。
  assert.equal(sessionScopeOf({ roomType: 'studio', workRound: { id: 'round-1' } }), 'studio:round-1:0')
  // 重开或退回递增 epoch，串一变就是新会话。
  assert.notEqual(sessionScopeOf(room), sessionScopeOf({ ...room, workRound: { id: 'round-1', sessionEpoch: 3 } }))
})

test('a chat session is scoped to the discussion round', () => {
  assert.equal(sessionScopeOf({ roomType: 'chat', chat: { round: 3 } }), 'chat:3')
  assert.equal(sessionScopeOf({ roomType: 'chat', chat: {} }), 'chat:0')
})

test('a room without a work round or a known type has no scope', () => {
  assert.equal(sessionScopeOf({ roomType: 'studio', workRound: null }), '')
  assert.equal(sessionScopeOf({ roomType: 'other' }), '')
  assert.equal(sessionScopeOf(null), '')
})
