import assert from 'node:assert/strict'
import test from 'node:test'
import { asksBeforeExternalAction, availableEngines, engineBlockCopy, engineBlockReason, engineReadiness, resolveEngine } from './engine-readiness.js'

const pi = { id: 'pi', available: true, authenticated: true }
const claude = { id: 'claude', available: false }

test('an engine is found by its instance id', () => {
  assert.equal(resolveEngine([pi, claude], 'pi')?.id, 'pi')
  assert.equal(resolveEngine([pi, claude], 'nope'), undefined)
})

test('the available list names engines only', () => {
  assert.equal(availableEngines([pi, claude]), 'pi')
})

test('engine block copy has one sentence per reason, shared by server and UI', () => {
  assert.equal(engineBlockCopy('登录失效'), '这个 Agent 还没登录。')
  assert.equal(engineBlockCopy('还不能改文件、跑命令'), '这个 Agent 这一版还不能改文件、跑命令。')
  assert.equal(engineBlockCopy('没有这个 Agent', { available: 'pi' }), '这个 Agent 现在不可用；可用：pi')
  assert.equal(engineBlockCopy('还不能改文件、跑命令', { subject: '这个选项' }), '这个选项这一版还不能改文件、跑命令。')
})

test('readiness only asks what the product knows: installed, logged in, able to act', () => {
  const acting = { id: 'a', available: true, capabilities: { tools: true, contracts: true } }
  const loggedOut = { id: 'b', available: true, authenticated: false, capabilities: { tools: true, contracts: true } }
  const readOnly = { id: 'c', available: true, capabilities: { tools: true } }
  const readiness = engineReadiness([acting, loggedOut, readOnly], { requireActing: true })
  assert.deepEqual(readiness.ready.map(item => item.id), ['a'])
  assert.deepEqual(readiness.missingLogin.map(item => item.id), ['b'])
  assert.deepEqual(readiness.noActing.map(item => item.id), ['c'])
  assert.equal(readiness.canStart, true)
})

test('an engine is ready when it is installed, logged in and able to act', () => {
  assert.equal(engineBlockReason(pi), '')
  assert.equal(engineBlockReason({ ...pi, capabilities: { tools: true, contracts: true } }, { requireActing: true }), '')
  assert.equal(engineBlockReason({ id: 'x', available: true, capabilities: {} }, { requireActing: true }), '还不能改文件、跑命令')
})

test('external actions ask per engine: native channel or base gateway', () => {
  // pi 有原生审批通道；claude / codex 没有原生通道，但外部 MCP 工具由基座网关先问。
  assert.equal(asksBeforeExternalAction({ capabilities: { approvalReview: true } }), true)
  assert.equal(asksBeforeExternalAction({ capabilities: { approvalReview: false, mcpApproval: true } }), true)
  assert.equal(asksBeforeExternalAction({ capabilities: { approvalReview: false, mcpApproval: false } }), false)
  assert.equal(asksBeforeExternalAction({ capabilities: {} }), false)
  assert.equal(asksBeforeExternalAction(undefined), false)
})
