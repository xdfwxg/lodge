import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { copyIssueOf } from './product-copy.js'
import { CAPABILITY_GUARANTEES, capabilityLabelOf, isHardCapability } from './capability-guarantees.js'

test('every capability in the base spec has one user-facing label here', () => {
  const spec = JSON.parse(readFileSync(new URL('../base-rs/sandbox-capabilities.json', import.meta.url), 'utf8'))
  for (const capability of spec.capabilities) {
    const label = capabilityLabelOf(capability.id)
    assert.notEqual(label, capability.id, `${capability.id} 缺用户措辞`)
    assert.equal(copyIssueOf(label), null, `${capability.id}:${label}`)
    assert.equal(typeof isHardCapability(capability.id), 'boolean')
  }
  assert.equal(capabilityLabelOf('nope'), 'nope')
  assert.equal(isHardCapability('nope'), false)
  // 所有保护默认都是硬保证；哪条放软只改这一处。
  assert.ok(Object.values(CAPABILITY_GUARANTEES).every(item => item.hard === true))
})
