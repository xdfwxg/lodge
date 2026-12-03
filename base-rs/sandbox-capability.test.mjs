// 能力 schema：三态只由探针结果算出，清单本身不写状态。
import test from 'node:test'
import assert from 'node:assert/strict'
import { capabilityReport, capabilityState, profileCapabilities } from './sandbox-capability.mjs'

const write = { id: 'write-boundary', label: '写边界', hard: true, degradedOk: false, probes: ['workWrite', 'homeWrite'] }
const soft = { id: 'ui', label: '界面', hard: false, degradedOk: true, probes: ['clipboard'] }

test('all probes on expectation is granted', () => {
  const result = capabilityState({ capability: write, probes: { workWrite: 'ok', homeWrite: 'denied:EPERM' }, expected: { workWrite: 'ok', homeWrite: 'denied' } })
  assert.equal(result.state, 'granted')
  assert.deepEqual(result.reasons, [])
})

test('a hard capability that misses is unsupported, with the reason', () => {
  const result = capabilityState({ capability: write, probes: { workWrite: 'ok', homeWrite: 'ok' }, expected: { workWrite: 'ok', homeWrite: 'denied' } })
  assert.equal(result.state, 'unsupported')
  assert.deepEqual(result.reasons, [{ probe: 'homeWrite', actual: 'ok', expected: 'denied' }])
})

test('a capability that may degrade reports degraded instead of unsupported', () => {
  const result = capabilityState({ capability: soft, probes: { clipboard: 'allowed' }, expected: { clipboard: 'denied' } })
  assert.equal(result.state, 'degraded')
})

test('a probe the profile does not measure is skipped', () => {
  assert.equal(capabilityState({ capability: write, probes: {}, expected: {} }), null)
})

test('the report keeps per-profile states and a gap list', () => {
  const report = capabilityReport({
    backend: 'seatbelt',
    standard: { probes: { workWrite: 'ok', homeWrite: 'denied:EPERM' }, expected: { workWrite: 'ok', homeWrite: 'denied' } },
    strict: { probes: { workWrite: 'ok', homeWrite: 'ok' }, expected: { workWrite: 'ok', homeWrite: 'denied' } },
    at: 1,
  })
  assert.equal(report.backend, 'seatbelt')
  assert.equal(report.profiles.standard.capabilities['write-boundary'].state, 'granted')
  assert.equal(report.profiles.strict.capabilities['write-boundary'].state, 'unsupported')
  assert.equal(report.profiles.strict.gaps[0].id, 'write-boundary')
})
