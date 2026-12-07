import assert from 'node:assert/strict'
import test from 'node:test'
import { costCellOf, costOfUsage, costSummaryOf, costTextOf } from './costs.mjs'

test('an unreported cost stays unknown, not zero', () => {
  assert.deepEqual(costOfUsage({ turns: 3, tokens: {}, costMicroUsd: 0, costStatus: 'unknown' }), {
    costStatus: 'unknown',
    costUsd: null,
    costLowerBoundUsd: null,
  })
  assert.equal(costTextOf(costSummaryOf([costOfUsage(null)])), '未报（1 次运行都没有用量）')
  assert.equal(costCellOf(costOfUsage(undefined)), '—')
})

test('a reported zero is a real value, not unknown', () => {
  assert.deepEqual(costOfUsage({ costMicroUsd: 0, costStatus: 'reported' }), {
    costStatus: 'reported',
    costUsd: 0,
    costLowerBoundUsd: null,
  })
  assert.equal(costCellOf(costOfUsage({ costMicroUsd: 0, costStatus: 'reported' })), '$0.0000')
})

test('a partial cost is a lower bound and is not averaged as exact', () => {
  const reported = costOfUsage({ costMicroUsd: 4_000, costStatus: 'reported' })
  const partial = costOfUsage({ costMicroUsd: 1_000, costStatus: 'partial' })
  const unknown = costOfUsage(null)
  const summary = costSummaryOf([reported, partial, unknown])
  assert.equal(summary.reportedRuns, 1)
  assert.equal(summary.partialRuns, 1)
  assert.equal(summary.unknownRuns, 1)
  assert.equal(summary.total, 0.004)
  assert.equal(summary.mean, 0.004)
  assert.equal(summary.lowerBoundTotal, 0.001)
  assert.equal(costTextOf(summary), '平均 $0.0040 · 合计 $0.0040 · 未报 1 次 · 只报下限 1 次（至少 $0.0010）')
  assert.equal(costCellOf(partial), '≥$0.0010')
})

test('a run marked reported without a finite number is not counted as known', () => {
  const summary = costSummaryOf([{ costStatus: 'reported', costUsd: null }])
  assert.equal(summary.reportedRuns, 0)
  assert.equal(summary.unknownRuns, 1)
  assert.equal(summary.mean, null)
})
