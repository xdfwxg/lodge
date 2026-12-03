import assert from 'node:assert/strict'
import test from 'node:test'
import { computeMetrics } from './metrics.mjs'

test('no stop means no recovery rate to report', () => {
  const metrics = computeMetrics([
    { stops: 0, recovered: false, assignments: 2, duplicateDispatches: 0 },
  ])
  assert.equal(metrics.recoveryRate, null)
  assert.equal(metrics.duplicateRate, 0)
})

test('recovery counts only stopped runs that delivered', () => {
  const metrics = computeMetrics([
    { stops: 1, recovered: true, assignments: 3, duplicateDispatches: 0 },
    { stops: 2, recovered: false, assignments: 2, duplicateDispatches: 1 },
    { stops: 0, recovered: true, assignments: 1, duplicateDispatches: 0 },
  ])
  assert.equal(metrics.stoppedRuns, 2)
  assert.equal(metrics.recoveredRuns, 1)
  assert.equal(metrics.recoveryRate, 0.5)
})

test('duplicate dispatch rate is over all work assignments', () => {
  const metrics = computeMetrics([
    { stops: 0, assignments: 4, duplicateDispatches: 1 },
    { stops: 0, assignments: 6, duplicateDispatches: 2 },
  ])
  assert.equal(metrics.assignments, 10)
  assert.equal(metrics.duplicateDispatches, 3)
  assert.equal(metrics.duplicateRate, 0.3)
})

test('empty results do not divide by zero', () => {
  const metrics = computeMetrics([])
  assert.equal(metrics.runs, 0)
  assert.equal(metrics.recoveryRate, null)
  assert.equal(metrics.duplicateRate, 0)
})
