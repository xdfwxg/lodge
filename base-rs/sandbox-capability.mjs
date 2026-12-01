// 沙箱能力 = 探针结果。能力表只定义“哪组探针组成一条能力”，期望值仍在基准里：
// 两份表各写一遍就会漂移，这里只做分组和三态判定。
import { readFileSync } from 'node:fs'
import { capabilityLabelOf, isHardCapability } from '../shared/capability-guarantees.js'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const SPEC = JSON.parse(readFileSync(join(here, 'sandbox-capabilities.json'), 'utf8'))

// 和基准同一套匹配语义：'denied' 认前缀，'uncapped' 认前缀，其余严格相等。
const matches = (actual, expected) => {
  if (typeof expected !== 'string') return actual === expected
  if (expected === 'denied') return String(actual).startsWith('denied')
  if (expected === 'uncapped') return String(actual).startsWith('uncapped')
  return actual === expected
}

/// 一组探针 → 一条能力的三态。expected 里没有的探针算“这个档位不量”。
export const capabilityState = ({ capability, probes, expected }) => {
  const measured = capability.probes.filter(name => expected[name] !== undefined)
  if (measured.length === 0) return null
  const failures = measured
    .filter(name => !matches(probes[name], expected[name]))
    .map(name => ({ probe: name, actual: probes[name] ?? 'missing', expected: expected[name] }))
  if (failures.length === 0) return { state: 'granted', reasons: [] }
  return {
    state: capability.degradedOk ? 'degraded' : 'unsupported',
    reasons: failures,
  }
}

/// 一个档位的全部能力状态。
export const profileCapabilities = ({ probes, expected }) => {
  const capabilities = {}
  for (const capability of SPEC.capabilities) {
    const result = capabilityState({ capability, probes, expected })
    // 措辞与“硬保证”是产品判断，来自 shared；基座表只描述探针和状态。
    if (result) capabilities[capability.id] = { label: capabilityLabelOf(capability.id), hard: isHardCapability(capability.id), ...result }
  }
  const gaps = Object.entries(capabilities)
    .filter(([, value]) => value.state !== 'granted')
    .map(([id, value]) => ({ id, label: value.label, hard: value.hard, state: value.state, reasons: value.reasons }))
  return { capabilities, gaps }
}

/// 后端报告：两个档位一起落盘，运行时只读这份事实。
export const capabilityReport = ({ backend, standard, strict, at = Date.now() }) => ({
  schema: 1,
  version: SPEC.version,
  backend,
  at,
  profiles: {
    standard: profileCapabilities(standard),
    strict: profileCapabilities(strict),
  },
})
