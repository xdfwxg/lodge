import assert from 'node:assert/strict'
import test from 'node:test'
import { terminalRoom } from './lifecycle.mjs'

test('a finished idle room is terminal and can be cleaned up', () => {
  // 真 bug：旧判断认 'complete'，而房间状态里没有这个值，跑完的评测房于是永远留在库里。
  assert.equal(terminalRoom({ state: 'idle', workRound: { status: 'completed' } }), true)
  assert.equal(terminalRoom({ state: 'idle', workRound: { status: 'rejected' } }), true)
  assert.equal(terminalRoom({ state: 'idle', workRound: { status: 'failed' } }), true)
  assert.equal(terminalRoom({ state: 'stopped', workRound: { status: 'active' } }), true)
})

test('a room that can still run is never deleted', () => {
  assert.equal(terminalRoom({ state: 'active', workRound: { status: 'active' } }), false)
  assert.equal(terminalRoom({ state: 'paused', workRound: { status: 'active' } }), false)
  assert.equal(terminalRoom({ state: 'idle', workRound: { status: 'active' } }), false)
  assert.equal(terminalRoom({ state: 'idle' }), false)
  assert.equal(terminalRoom(null), false)
})
