import assert from 'node:assert/strict'
import test from 'node:test'
import { agentRowOf, agentRowsOf, agentStateLabel } from './engine-settings.js'

test('an agent reads as usable, unchecked, unusable or logged out', () => {
  assert.equal(agentStateLabel({ state: 'available', available: true }), '可用')
  assert.equal(agentStateLabel({ state: 'unknown' }), '没检查过')
  assert.equal(agentStateLabel({ state: 'unavailable', available: false }), '不可用')
  assert.equal(agentStateLabel({ state: 'available', available: true, authenticated: false }), '登录失效')
})

test('a row says where the agent is and why it cannot be used', () => {
  const row = agentRowOf({
    id: 'pi',
    name: 'Pi',
    state: 'unavailable',
    available: false,
    reason: '这个版本的 pi 缺 --extension：先升级再用。',
    version: '1.6.1',
    binary: '/usr/local/bin/pi',
    login: { args: ['login'], command: 'pi' },
  })
  assert.equal(row.name, 'Pi')
  assert.equal(row.state, '不可用')
  assert.match(row.detail, /1\.6\.1 · \/usr\/local\/bin\/pi/)
  assert.match(row.reason, /--extension/)
  assert.equal(row.canLogin, true, '有登录入口才给登录按钮')
})

test('a usable agent has no reason and no login button', () => {
  const row = agentRowOf({ id: 'claude', name: 'Claude Code', state: 'available', available: true, authenticated: true })
  assert.equal(row.usable, true)
  assert.equal(row.reason, '')
  assert.equal(row.canLogin, false)
  assert.equal(row.detail, '')
})

test('an unchecked agent says so instead of looking broken', () => {
  const row = agentRowsOf([{ id: 'codex', state: 'unknown', reason: '还没有检查过这个 Agent' }])[0]
  assert.equal(row.state, '没检查过')
  assert.equal(row.usable, false)
  assert.equal(row.reason, '还没有检查过这个 Agent')
})
