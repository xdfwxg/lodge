import assert from 'node:assert/strict'
import test from 'node:test'
import { gatesFor } from './gates.mjs'
import { SCOPEABLE_STEPS, stepsForChangedPaths } from './gate-scope.mjs'

test('docs-only changes skip the heavy suites but keep the cheap gates', () => {
  const steps = stepsForChangedPaths(['docs/bots.md'])
  assert.ok(steps.includes('test'))
  assert.ok(steps.includes('check:docs'))
  assert.equal(steps.includes('test:ui'), false)
  assert.equal(steps.includes('check:base'), false)
  assert.equal(steps.includes('smoke:electron'), false)
  assert.equal(steps.includes('eval:rooms -- --validate'), false)
})

test('a base change runs the base gates and skips the UI end-to-end', () => {
  const steps = stepsForChangedPaths(['base-rs/src/sandbox/mod.rs'])
  assert.ok(steps.includes('check:base'))
  assert.ok(steps.includes('check:sandbox'))
  assert.equal(steps.includes('test:ui'), false)
  assert.equal(steps.includes('smoke:electron'), false)
})

test('a server change runs the UI end-to-end but not the base tests', () => {
  const steps = stepsForChangedPaths(['server/crew/stop.js'])
  assert.ok(steps.includes('test:ui'))
  assert.equal(steps.includes('check:base'), false)
})

test('an empty change list never loosens the gate', () => {
  const all = gatesFor()
  assert.deepEqual(stepsForChangedPaths([]), all)
})

test('changing the gate itself always runs the whole gate', () => {
  const all = gatesFor()
  assert.deepEqual(stepsForChangedPaths(['scripts/run-gates.mjs']), all)
  assert.deepEqual(stepsForChangedPaths(['.githooks/pre-commit']), all)
})

test('every scoped step names a real gate step', () => {
  for (const step of SCOPEABLE_STEPS) assert.ok(gatesFor().includes(step), `未登记的门禁步骤：${step}`)
})
