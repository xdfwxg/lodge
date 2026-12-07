import assert from 'node:assert/strict'
import test from 'node:test'
import { goalCoverageOf, goalCoverageTextOf } from './goal-coverage.js'

const outcomes = (...covers) => covers.map((quotes, index) => ({ id: `c${index + 1}`, covers: quotes }))

test('every goal sentence is covered, written off, or reported as uncovered', () => {
  const coverage = goalCoverageOf({
    goal: '把导出按钮做出来。下拉里只放 CSV 和 JSON。不改移动端布局。',
    outcomes: outcomes(['把导出按钮做出来'], ['下拉里只放 CSV 和 JSON']),
    nonGoals: ['不改移动端布局'],
  })
  assert.equal(coverage.total, 3)
  assert.equal(coverage.covered, 2)
  assert.equal(coverage.excluded, 1)
  assert.deepEqual(coverage.uncovered, [])
  assert.match(goalCoverageTextOf(coverage), /2 句有契约要求，1 句写明不做/)
})

test('a goal sentence nobody quotes is listed verbatim', () => {
  const coverage = goalCoverageOf({
    goal: '把导出按钮做出来。README 里补两行用法。',
    outcomes: outcomes(['把导出按钮做出来']),
  })
  assert.equal(coverage.uncovered.length, 1)
  assert.match(coverage.uncovered[0].text, /README 里补两行用法/)
  assert.match(goalCoverageTextOf(coverage), /没有着落/)
})

test('a quote that spans several sentences covers each of them', () => {
  const coverage = goalCoverageOf({
    goal: '先归一化。再转小写。',
    outcomes: outcomes(['先归一化。再转小写']),
  })
  assert.equal(coverage.covered, 2)
  assert.deepEqual(coverage.uncovered, [])
})

test('old contracts without covers do not report every sentence as missing', () => {
  const coverage = goalCoverageOf({ goal: '做一件事。再做一件。', outcomes: [{ id: 'c1' }] })
  assert.equal(coverage.hasCovers, false)
  assert.equal(goalCoverageTextOf(coverage), '')
})
