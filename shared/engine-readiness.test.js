import assert from 'node:assert/strict'
import test from 'node:test'
import { asksBeforeExternalAction, availableEngines, engineBlockReason, engineHasModel, modelBlockReason, modelLabelOf, resolveEngine } from './engine-readiness.js'

const pi = {
  id: 'pi',
  available: true,
  authenticated: true,
  models: { default: 'deepseek/deepseek-flash', options: [{ id: 'deepseek/deepseek-flash' }] },
}
const claude = { id: 'claude', available: false, models: { default: '', options: [] } }

test('an engine is found by its instance id', () => {
  assert.equal(resolveEngine([pi, claude], 'pi', '')?.id, 'pi')
})

test('a vendor name resolves when exactly one instance offers that model', () => {
  assert.equal(resolveEngine([pi, claude], 'anthropic', 'deepseek/deepseek-flash')?.id, 'pi')
})

test('an unknown model and vendor stay unresolved', () => {
  assert.equal(resolveEngine([pi, claude], 'anthropic', 'claude-sonnet-4-5-20250929'), undefined)
})

test('the available list names instances and their models', () => {
  assert.equal(availableEngines([pi, claude]), 'pi · deepseek/deepseek-flash')
})

test('a model outside the instance options is refused with the real list', () => {
  assert.equal(modelBlockReason(pi, 'deepseek/deepseek-flash'), '')
  assert.match(modelBlockReason(pi, 'claude-sonnet-4-5-20250929'), /pi 可用：deepseek\/deepseek-flash/)
})

test('an instance without a declared list does not pretend to validate', () => {
  assert.equal(modelBlockReason({ id: 'x', models: { options: [] } }, 'anything'), '')
})

test('an engine whose model comes from the CLI is usable without a model list', () => {
  // 真实现场：Claude Code 在“本机的 Agent”里显示可用，配置成员时却写着「未配置模型」。
  const viaCli = { id: 'claude', available: true, authenticated: true, models: { default: '', options: [], source: 'cli' } }
  assert.equal(engineHasModel(viaCli), true)
  assert.equal(engineBlockReason(viaCli), '')
  assert.equal(modelLabelOf(viaCli), '默认模型')
  // 没有模型、也没声明的引擎仍然算没配模型。
  assert.equal(engineHasModel({ id: 'x', models: { default: '', options: [] } }), false)
  assert.equal(engineBlockReason({ id: 'x', available: true, models: { default: '', options: [] } }), '没有配置模型')
})

test('external actions ask per engine: native channel or base gateway', () => {
  // pi 有原生审批通道；claude / codex 没有原生通道，但外部 MCP 工具由基座网关先问。
  assert.equal(asksBeforeExternalAction({ capabilities: { approvalReview: true } }), true)
  assert.equal(asksBeforeExternalAction({ capabilities: { approvalReview: false, mcpApproval: true } }), true)
  assert.equal(asksBeforeExternalAction({ capabilities: { approvalReview: false, mcpApproval: false } }), false)
  assert.equal(asksBeforeExternalAction({ capabilities: {} }), false)
  assert.equal(asksBeforeExternalAction(undefined), false)
})
