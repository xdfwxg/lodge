import assert from 'node:assert/strict'
import test from 'node:test'
import { assertLease, hostLease, turnLeaseFor, VERIFIER_BUDGET } from './turn-lease.js'
import { supportsToolScoping } from './tool-scope.js'
import { TRUST_LEVELS, policyOfLevel } from '../../shared/trust-level.js'

const executor = {
  roleKind: 'executor',
  approval: 'auto',
  permissions: { read: true, write: true, exec: true },
}

test('an executor lease is one object with tools, copy, mcp, budget and sandbox', () => {
  const lease = turnLeaseFor({
    member: executor,
    engine: 'pi',
    grants: [{ server: 'desktop', approval: 'auto' }, { server: 'github', approval: 'ask' }],
    roomTools: ['lodge_gate'],
    contractTools: ['mcp__lodge_gate__'],
  })
  assert.deepEqual(lease.tools.native, ['read', 'grep', 'find', 'ls', 'write', 'edit', 'bash'])
  assert.ok(lease.tools.deny.includes('mcp:agents:*'), 'agents 协调面所有成员都隐藏')
  assert.deepEqual(lease.tools.contract, ['mcp__lodge_gate__'])
  assert.equal(lease.work.copy, 'read-write')
  assert.deepEqual(lease.mcp.servers, ['desktop', 'github', 'lodge_gate'])
  assert.deepEqual(lease.mcp.auto, ['desktop'], '工作区已同意的提供方不再逐条问')
  assert.equal(lease.approval, 'auto')
  // 档位不写死：交给基座按平台默认（macOS 严格档，Windows 标准档）。
  assert.equal(lease.profile, undefined)
  assert.equal(lease.network, 'proxy')
  assert.ok(lease.budget.toolCalls > 0)
  assert.ok(lease.limits.processes > 0)
  // 越界进时间线：工作室每一步都开着拒绝捕获，主持人席位不写结果、不需要。
  assert.equal(lease.denials, true)
})

test('codex uses the same platform default profile as every other engine', () => {
  const lease = turnLeaseFor({ member: executor, engine: 'codex', grants: [], roomTools: [], contractTools: [] })
  assert.equal(lease.profile, undefined)
})

test('a planner lease is read-only and cannot submit verdicts', () => {
  const lease = turnLeaseFor({
    member: { roleKind: 'planner', permissions: { read: true } },
    engine: 'pi',
  })
  assert.deepEqual(lease.tools.native, ['read', 'grep', 'find', 'ls'])
  assert.equal(lease.work.copy, 'read-only')
  assert.ok(lease.tools.deny.some(selector => selector.includes('submit_verdict')))
  assert.deepEqual(lease.mcp.servers, [])
})

test('room policy decides approval and network; an engine that cannot scope keeps asking', () => {
  const policy = { files: 'direct', network: 'model', external: 'auto' }
  const scoped = turnLeaseFor({ member: executor, engine: 'pi', scope: 'exact', policy })
  assert.equal(scoped.network, 'model')
  assert.equal(scoped.approval, 'auto', '声明了 exact 的引擎可以按房间策略省掉逐次审批')
  const blunt = turnLeaseFor({ member: executor, engine: 'codex', scope: 'coarse', policy })
  assert.equal(blunt.approval, 'ask', '收窄不了的引擎只能继续问人')
})

test('a trust level derives exactly the lease the old settings did', () => {
  for (const level of TRUST_LEVELS) {
    const fromLevel = turnLeaseFor({ member: executor, engine: 'pi', scope: 'exact', policy: policyOfLevel(level.id) })
    const fromKeys = turnLeaseFor({ member: executor, engine: 'pi', scope: 'exact', policy: { ...level.policy } })
    assert.deepEqual(fromLevel, fromKeys, `${level.id}: 等级只是同一组键的别名`)
  }
  const careful = turnLeaseFor({ member: executor, engine: 'pi', scope: 'exact', policy: policyOfLevel('careful') })
  assert.equal(careful.approval, 'ask')
  assert.equal(careful.network, 'model')
  const standard = turnLeaseFor({ member: executor, engine: 'pi', scope: 'exact', policy: policyOfLevel('standard') })
  const free = turnLeaseFor({ member: executor, engine: 'pi', scope: 'exact', policy: policyOfLevel('free') })
  assert.equal(free.approval, 'auto')
  assert.equal(free.network, 'proxy')
  // 允许的网站是平台维护的清单：最稳没有，标准和放手都拿到同一份开发网站。
  assert.deepEqual(careful.sites, [])
  assert.ok(standard.sites.includes('registry.npmjs.org'))
  assert.deepEqual(standard.sites, free.sites)
})

test('tool scoping reads the base-declared scope, not the engine name', () => {
  assert.equal(supportsToolScoping('exact'), true)
  assert.equal(supportsToolScoping('pi'), false)
  assert.equal(supportsToolScoping('coarse'), false)
  assert.equal(supportsToolScoping(undefined), false)
})

test('a host seat has no tools, a read-only copy and the platform default profile', () => {
  const lease = hostLease({ approval: 'ask' })
  assert.deepEqual(lease.tools.native, [])
  assert.equal(lease.work.copy, 'read-only')
  assert.equal(lease.profile, undefined)
  assert.equal(lease.network, 'proxy')
  assert.equal(lease.denials, undefined, '聊天室主持人席位不产出交付，不捕获越界')
})

test('a role closes with its own tools, not any submission', () => {
  const plannerLease = turnLeaseFor({ member: { roleKind: 'planner', permissions: { read: true } } })
  const executorLease = turnLeaseFor({ member: executor })
  const verifierLease = turnLeaseFor({ member: { roleKind: 'verifier', permissions: { read: true, exec: true } } })
  // 规划师一回合可能交方案、给退回决定、问人、叫停；这些都能关掉它自己的回合。
  assert.equal(plannerLease.closure.mode, 'required')
  for (const tool of ['submit_plan', 'submit_decision', 'ask_decision', 'stop_round']) {
    assert.ok(plannerLease.closure.tools.includes(tool), tool)
  }
  assert.deepEqual(executorLease.closure, { mode: 'required', tools: ['submit_work'] })
  assert.deepEqual(verifierLease.closure, { mode: 'required', tools: ['submit_verdict'] })
  assert.deepEqual(hostLease().closure, { mode: 'none' })
  // 验收员只连模型：没有额外网站，即使房间允许。
  assert.deepEqual(verifierLease.sites, [])
  assert.deepEqual(hostLease().sites, [])
  // 执行官在默认策略下有平台维护的开发网站。
  assert.ok(executorLease.sites.includes('github.com'))
  // 房间显式加过的网站随租约走；验收员仍然没有额外网站。
  const amended = turnLeaseFor({
    member: executor,
    policy: policyOfLevel('standard'),
    room: { policy: policyOfLevel('standard'), egressSites: ['docs.example.com'] },
  })
  assert.ok(amended.sites.includes('docs.example.com'))
  const amendedVerifier = turnLeaseFor({
    member: { roleKind: 'verifier', permissions: { read: true, exec: true } },
    policy: policyOfLevel('standard'),
    room: { policy: policyOfLevel('standard'), egressSites: ['docs.example.com'] },
  })
  assert.deepEqual(amendedVerifier.sites, [])
  // 引擎自己的控制面只在允许上网的房间里进租约；只连模型时连提都不提。
  const withPlane = turnLeaseFor({
    member: executor,
    policy: policyOfLevel('standard'),
    engineSites: ['chatgpt.com'],
  })
  assert.ok(withPlane.sites.includes('chatgpt.com'))
  const modelOnly = turnLeaseFor({
    member: executor,
    policy: policyOfLevel('careful'),
    engineSites: ['chatgpt.com'],
  })
  assert.ok(!modelOnly.sites.includes('chatgpt.com'))
  const verifierPlane = turnLeaseFor({
    member: { roleKind: 'verifier', permissions: { read: true, exec: true } },
    policy: policyOfLevel('standard'),
    engineSites: ['chatgpt.com'],
  })
  assert.deepEqual(verifierPlane.sites, ['chatgpt.com'], '验收员也能用带自己控制面的引擎，只不额外给房间网站')
})

test('a misspelled lease is refused at construction, not silently weakened', () => {
  const base = turnLeaseFor({ member: executor })
  assert.throws(() => assertLease({ ...base, work: { copy: 'read-writ' } }), /work\.copy/)
  assert.throws(() => assertLease({ ...base, approval: 'never' }), /approval/)
  assert.throws(() => assertLease({ ...base, profile: 'loose' }), /profile/)
  assert.equal(assertLease({ ...base, profile: 'standard' }).profile, 'standard', '显式写档位仍然有效')
  assert.throws(() => assertLease({ ...base, network: 'open' }), /network/)
  assert.throws(() => assertLease({ ...base, denials: 'yes' }), /denials/)
  assert.throws(() => assertLease({ ...base, closure: { mode: 'required', tools: ['submit_other'] } }), /闭环工具/)
  assert.throws(() => assertLease({ ...base, closure: { mode: 'required', tools: [] } }), /闭环工具/)
  assert.throws(() => assertLease({ ...base, tools: { ...base.tools, native: 'read' } }), /tools\.native/)
  // 网站清单只认主机名；写 URL、端口、通配都当场拒绝，不能当成少了几个网站。
  assert.throws(() => assertLease({ ...base, sites: ['https://github.com'] }), /site/)
  assert.throws(() => assertLease({ ...base, sites: ['github.com:443'] }), /site/)
  assert.throws(() => assertLease({ ...base, sites: 'github.com' }), /sites/)
})


test('a verifier gets a smaller budget than an executor: it only judges what the platform cannot', () => {
  const verifier = turnLeaseFor({
    member: { roleKind: 'verifier', permissions: { read: true, exec: true } },
    engine: 'claude',
  })
  assert.equal(verifier.budget.toolCalls, VERIFIER_BUDGET.toolCalls)
  assert.equal(verifier.budget.maxMs, 5 * 60_000)
  assert.ok(verifier.budget.toolCalls < 100, '验收员不该有执行官的预算')
  const worker = turnLeaseFor({ member: executor, engine: 'pi' })
  assert.ok(worker.budget.toolCalls > verifier.budget.toolCalls)
  // 卡住的复核最坏三分钟就收口，不再挂十分钟。
  assert.ok(verifier.budget.maxMs <= 5 * 60_000)
})
