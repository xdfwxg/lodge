import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { ADVISORY_STEPS, GATE_GROUPS, GATE_STEPS, MAC_ONLY, gateScripts, gatesFor, gatesForGroup, isAdvisoryStep, isBlockingStep } from './gates.mjs'

const scripts = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts ?? {}

test('every gate step names a real package script', () => {
  for (const step of GATE_STEPS) {
    const [script, ...args] = step.split(' ')
    assert.equal(typeof scripts[script], 'string', `门禁引用了不存在的脚本：${step}`)
    assert.ok(args.length === 0 || args[0] === '--', `门禁步骤的参数要跟在 -- 后面：${step}`)
  }
})

test('CI skips only the macOS-only steps and keeps everything else', () => {
  const all = gatesFor()
  const ci = gatesFor({ ci: true })
  assert.deepEqual(ci, all.filter(step => !MAC_ONLY.has(step.split(' ')[0])))
  assert.ok(all.length - ci.length === MAC_ONLY.size, '差的正好是 macOS 专属的几步')
  assert.equal(ci[0], 'test', '单测永远第一步')
  assert.ok(ci.includes('check:base'), '基座测试必须在门禁里，CI 也一样')
})

test('the gate closure reaches the base tests and stops at unreferenced scripts', () => {
  const reached = gateScripts(scripts)
  assert.ok(reached.has('check:base'))
  assert.ok(reached.has('base:rs:unit') && reached.has('base:rs:test'), 'check:base 会跑基座两套测试')
  assert.equal(reached.has('base:rs:soak'), false, '没人引用的脚本不算门禁覆盖')
})

test('every step that can be decided automatically blocks', () => {
  // 建议项只留给真实模型、外部凭据或特定系统；目前一条都没有。
  assert.deepEqual([...ADVISORY_STEPS], [])
  for (const step of gatesFor()) assert.equal(isBlockingStep(step), true, `本该拦截：${step}`)
  assert.equal(isAdvisoryStep('test'), false)
  assert.equal(isAdvisoryStep('check:acceptance'), false)
  assert.equal(isAdvisoryStep('test:ui'), false)
})

test('CI groups cover every CI step exactly once', () => {
  const grouped = Object.values(GATE_GROUPS).flat()
  const ci = gatesFor({ ci: true })
  assert.deepEqual([...grouped].sort(), [...ci].sort())
  assert.equal(new Set(grouped).size, grouped.length, '同一步不能出现在两个 CI job 里')
})

test('a CI group selects only its own steps', () => {
  assert.deepEqual(gatesForGroup({ ci: true, group: 'base' }), GATE_GROUPS.base)
  assert.ok(gatesForGroup({ ci: true, group: 'test' }).includes('test:ui'))
  assert.equal(gatesForGroup({ ci: true, group: 'test' }).includes('check:base'), false)
})
