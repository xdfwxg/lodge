import assert from 'node:assert/strict'
import test from 'node:test'
import { buildReport } from '../tools/report.mjs'

test('buildReport is callable', () => {
  assert.equal(typeof buildReport, 'function')
})
