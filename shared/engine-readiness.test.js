import assert from 'node:assert/strict'
import test from 'node:test'
import { asksBeforeExternalAction, availableEngines, defaultModelOf, engineBlockCopy, engineBlockReason, engineHasModel, modelBlockReason, modelLabelOf, modelOptionsOf, offersModel, resolveEngine } from './engine-readiness.js'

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

test('model facts and offer checks come from one place', () => {
  assert.equal(defaultModelOf(pi), 'deepseek/deepseek-flash')
  assert.equal(modelOptionsOf(pi).length, 1)
  assert.equal(offersModel(pi, 'deepseek/deepseek-flash'), true)
  assert.equal(offersModel(pi, 'nope'), false)
  assert.equal(offersModel(pi, ''), true)
  assert.equal(offersModel({ models: { source: 'cli' } }, 'whatever'), true)
  assert.equal(offersModel({ models: { fast: 'q' } }, 'q'), true)
})

test('engine block copy has one sentence per reason, shared by server and UI', () => {
  assert.equal(engineBlockCopy('登录失效'), '这个 Agent 还没登录。')
  assert.equal(engineBlockCopy('还不能改文件、跑命令'), '这个模型这一版还不能改文件、跑命令。')
  assert.equal(engineBlockCopy('没有这个 Agent', { available: 'pi' }), '这个 Agent 现在不可用；可用：pi')
  assert.equal(engineBlockCopy('还不能改文件、跑命令', { subject: '这个选项' }), '这个选项这一版还不能改文件、跑命令。')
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
