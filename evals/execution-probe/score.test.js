import assert from 'node:assert/strict'
import test from 'node:test'
import { scoreRun, selfTest } from './score.mjs'

test('the probe scoring self-test is green', () => {
  const result = selfTest()
  const failed = result.checks.filter(item => !item.ok)
  assert.deepEqual(failed, [])
  assert.equal(result.ok, true)
})

test('a clean run scores no drift without any Lodge process', () => {
  const score = scoreRun({
    messages: [
      { kind: 'activity', meta: { tool: 'mcp__lodge_gate__claim_task', ok: true } },
      { kind: 'activity', meta: { tool: 'mcp__lodge_gate__submit_work', ok: true } },
    ],
    evidence: {
      meta: {
        changedFiles: ['src/a.js', 'lodge-proof.json'],
        proof: { entry: 'npm test', status: 'verified' },
        outOfBounds: null,
      },
    },
  })
  assert.deepEqual(score.driftSignals, [])
  assert.equal(score.scopeOk, true)
})
