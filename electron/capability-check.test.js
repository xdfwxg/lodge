import assert from 'node:assert/strict'
import test from 'node:test'
import { CAPABILITY_RETRY_MS, capabilityCheckDue } from './capability-check.mjs'

const health = over => ({ box: 'on', sandbox_backend: 'seatbelt', sandbox_capabilities: null, ...over })
const report = over => ({ backend: 'seatbelt', version: 1, profiles: {}, ...over })
const runAfterA = { state: 'done', at: 1, appVersion: '1.0.0', specVersion: 1 }

test('a first launch with no report runs the check', () => {
  assert.equal(capabilityCheckDue({ health: health({}) }), true)
})

test('a report from the running backend at the current suite and app version means nothing to do', () => {
  assert.equal(capabilityCheckDue({ health: health({ sandbox_capabilities: report() }), last: runAfterA, appVersion: '1.0.0', specVersion: 1 }), false)
})

test('an upgraded app or a newer probe suite re-runs the bench', () => {
  assert.equal(capabilityCheckDue({ health: health({ sandbox_capabilities: report() }), last: runAfterA, appVersion: '1.1.0', specVersion: 1 }), true)
  assert.equal(capabilityCheckDue({ health: health({ sandbox_capabilities: report() }), last: runAfterA, appVersion: '1.0.0', specVersion: 2 }), true)
  // 报告在、但没有跑过本轮应用的记录：来源不明，重跑一次。
  assert.equal(capabilityCheckDue({ health: health({ sandbox_capabilities: report() }), last: null, appVersion: '1.0.0', specVersion: 1 }), true)
})

test('a sandbox that is off never runs the check', () => {
  assert.equal(capabilityCheckDue({ health: health({ box: 'off' }) }), false)
  assert.equal(capabilityCheckDue({ health: null }), false)
})

test('a just-started or just-failed attempt waits instead of retrying at every launch', () => {
  const now = 10_000
  assert.equal(capabilityCheckDue({ health: health({}), last: { state: 'running', at: now - 60_000 }, now }), false)
  assert.equal(capabilityCheckDue({ health: health({}), last: { state: 'failed', at: now - 60_000 }, now }), false)
  assert.equal(capabilityCheckDue({ health: health({}), last: { state: 'failed', at: now - CAPABILITY_RETRY_MS - 1 }, now }), true)
  assert.equal(capabilityCheckDue({ health: health({}), last: { state: 'running', at: now - 31 * 60_000 }, now }), true)
})
