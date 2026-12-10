import assert from 'node:assert/strict'
import test from 'node:test'
import { FACT_LABEL, FACTS_ASK, copyIssueOf, missingFactsLabelOf } from './product-copy.js'

test('facts copy avoids internal words and second person', () => {
  for (const value of Object.values(FACT_LABEL)) assert.equal(copyIssueOf(value), null, value)
  for (const value of Object.values(FACTS_ASK)) {
    assert.equal(copyIssueOf(value), null, value)
    assert.doesNotMatch(value, /你/)
  }
})

test('an unknown fact falls back to a plain word instead of an internal key', () => {
  assert.equal(missingFactsLabelOf(['goal']), '目标原话')
  assert.equal(missingFactsLabelOf(['not-a-fact']), '一项内容')
  assert.equal(missingFactsLabelOf([]), '')
})
