import assert from 'node:assert/strict'
import test from 'node:test'
import { bodyIssueOf, bodyIssueText } from './body-check.js'

test('a represented body is ready unless it is missing, unavailable or logged out', () => {
  assert.equal(bodyIssueOf(undefined), '')
  assert.equal(bodyIssueOf({ instanceId: 'pi', available: true, capabilities: { scope: 'exact' } }), '')
  assert.equal(bodyIssueOf({ instanceId: 'pi', available: true, authenticated: false, capabilities: { scope: 'exact' } }), '登录失效')
  assert.equal(bodyIssueOf({ instanceId: 'pi', available: false, reason: 'CLI not found' }), 'CLI not found')
  assert.equal(bodyIssueOf({ instanceId: 'pi', available: false, reason: '' }), 'Agent 不可用')
  assert.equal(bodyIssueOf({ instanceId: 'pi', available: true, models: { default: '', options: [] }, capabilities: { scope: 'exact' } }), '没有配置模型')
})

test('body issues name the member they belong to', () => {
  const text = bodyIssueText([
    { member: { name: '执行官' }, issue: '登录失效' },
    { member: { name: '验收员' }, issue: '' },
    { member: { name: '规划师' }, issue: 'Agent 不可用' },
  ])
  assert.equal(text, '执行官：登录失效；规划师：Agent 不可用')
})
