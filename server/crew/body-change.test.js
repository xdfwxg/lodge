import assert from 'node:assert/strict'
import test from 'node:test'
import { bodyChangeBlocker } from './body-change.js'

const room = overrides => ({
  state: 'active',
  busy: false,
  turnQueue: [],
  pauseReason: null,
  ...overrides,
})

test('body changes wait for a busy or speaking room', () => {
  assert.match(bodyChangeBlocker(room({ busyMembers: ['worker'] }), '换身体'), /等手上这次做完/)
  assert.match(bodyChangeBlocker(room({ roomType: 'chat', chat: { running: true } }), '移除成员'), /等手上这次做完/)
  assert.match(bodyChangeBlocker(room({ turnQueue: [{ state: 'queued' }] }), '加成员'), /等手上这次做完/)
  assert.equal(bodyChangeBlocker(room({}), '换身体'), null)
})

test('the lead turn that is applying a plan does not block adding its members', () => {
  // 组队发生在规划师自己的回合里：它自己在跑不算“房间在忙”，别的成员在跑才算。
  assert.equal(bodyChangeBlocker(room({ busyMembers: ['lead'] }), '加成员', { ignore: ['lead'] }), null)
  assert.match(
    bodyChangeBlocker(room({ busyMembers: ['lead', 'worker'] }), '加成员', { ignore: ['lead'] }),
    /等手上这次做完/,
  )
})

test('archived, stopped, offline or approval-paused rooms refuse body changes', () => {
  assert.match(bodyChangeBlocker(room({ archivedAt: 1 }), '换身体'), /已归档/)
  assert.match(bodyChangeBlocker(room({ state: 'stopped' }), '换身体'), /已停止/)
  assert.match(bodyChangeBlocker(room({ connectionError: 'x' }), '移除成员'), /连接中断/)
  assert.match(bodyChangeBlocker(room({ pauseReason: 'approval' }), '加成员'), /待确认/)
})
