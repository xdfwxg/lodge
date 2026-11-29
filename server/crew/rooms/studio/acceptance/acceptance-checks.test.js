import assert from 'node:assert/strict'
import { exec } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { setCommandRunner } from '../../../command-runner.js'
import { registerWorkspaceProvider } from '../../../workspace/index.js'
import { evidenceChecksOf, runAcceptance, uncheckedOutcomesOf } from './acceptance-checks.js'

const room = {
  plan: {
    contract: {
      outcomes: [
        { id: 'one', statement: 'A', observable: 'a', acceptance: { kind: 'evidence' } },
        { id: 'two', statement: 'B', observable: 'b', acceptance: { kind: 'evidence' } },
        { id: 'three', statement: 'C', observable: 'c', acceptance: { kind: 'judgment', why: '看语气' } },
        { id: 'four', statement: 'D', observable: 'd' },
      ],
    },
  },
  stages: [{ clauseIds: ['one', 'three'] }, { clauseIds: ['two', 'four'] }],
}

const evidence = (seq, checks, overrides = {}) => ({
  kind: 'evidence',
  seq,
  ts: 1000 + seq,
  meta: { stage: 0, checks, ...overrides },
})

test('checks come from what the executor handed in, for this step only', () => {
  const messages = [
    evidence(1, [{ outcomeId: 'one', command: 'npm test' }, { outcomeId: 'two', command: 'node b.mjs' }]),
  ]
  assert.deepEqual(evidenceChecksOf({ messages, room, stageIndex: 0 }).map(item => item.id), ['one'])
})

test('a judgment outcome never carries a gating command', () => {
  const messages = [evidence(1, [{ outcomeId: 'three', command: 'true' }])]
  assert.deepEqual(evidenceChecksOf({ messages, room, stageIndex: 0 }), [])
})

test('a claim before the last rework does not count', () => {
  const messages = [
    evidence(1, [{ outcomeId: 'one', command: 'old' }]),
    { kind: 'rework', seq: 2, meta: { stage: 0 } },
    evidence(3, [{ outcomeId: 'one', command: 'new' }]),
  ]
  assert.deepEqual(evidenceChecksOf({ messages, room, stageIndex: 0 }).map(item => item.command), ['new'])
})

test('after the planner turns a requirement back into evidence, the old command stops counting', () => {
  const messages = [evidence(1, [{ outcomeId: 'one', command: 'old' }])]
  const amended = { ...room, checkFloors: { one: 5000 } }
  assert.deepEqual(evidenceChecksOf({ messages, room: amended, stageIndex: 0 }), [])
  assert.deepEqual(uncheckedOutcomesOf({ messages, room: amended, stageIndex: 0 }), ['one'])
})

test('the same command is run once', () => {
  const messages = [
    evidence(1, [{ outcomeId: 'one', command: 'npm test' }]),
    evidence(2, [{ outcomeId: 'one', command: 'npm test' }]),
  ]
  assert.equal(evidenceChecksOf({ messages, room, stageIndex: 0 }).length, 1)
})

test('a room with no contract checks has nothing to run', () => {
  assert.deepEqual(evidenceChecksOf({ messages: [], room: { plan: { contract: { outcomes: [] } } }, stageIndex: 0 }), [])
  assert.deepEqual(evidenceChecksOf({ messages: [], room: {}, stageIndex: 0 }), [])
})

test('the contract example is run on the delivery, not just handed to the verifier', async () => {
  // 真房（真实评测 verify-catch）：检查全绿、契约例子却没成立，只有验收员亲手跑才发现。
  // 现在平台在交付副本里原样跑例子，把标准输出和 expect 比。
  const dir = mkdtempSync(join(tmpdir(), 'lodge-probe-'))
  writeFileSync(join(dir, 'slug.mjs'), 'console.log("a-b")\n')
  registerWorkspaceProvider('probe-test', {
    capabilities: () => ({}),
    isolatedCopy: () => ({ path: dir }),
    removeIsolatedCopy: () => {},
  })
  const run = promisify(exec)
  setCommandRunner(async ({ cwd, command }) => {
    try {
      const { stdout, stderr } = await run(command, { cwd, timeout: 30_000 })
      return { code: 0, timedOut: false, stdout, stderr, durationMs: 0 }
    } catch (error) {
      return { code: Number.isInteger(error?.code) ? error.code : null, timedOut: error?.killed === true, stdout: String(error?.stdout ?? ''), stderr: String(error?.stderr ?? ''), durationMs: 0 }
    }
  })
  try {
    const results = await runAcceptance({
      room: { repoPath: dir, workspace: { provider: 'probe-test' } },
      behavior: 'preserve',
      checks: [
        { id: 'matches', statement: 'A', command: 'node slug.mjs', examples: [{ input: 'node slug.mjs', expect: 'a-b' }, { input: 'node slug.mjs', expect: 'a-b ' }] },
        { id: 'contradicts', statement: 'B', command: 'node slug.mjs', examples: [{ input: 'node slug.mjs', expect: 'a-b' }, { input: 'node slug.mjs', expect: 'ab' }] },
        { id: 'broken', statement: 'C', command: 'node slug.mjs', examples: [{ input: 'node missing.mjs', expect: 'x' }] },
        { id: 'no-example', statement: 'D', command: 'node slug.mjs' },
      ],
    })
    const probe = id => results.find(item => item.id === id)?.exampleProbe
    const probes = id => results.find(item => item.id === id)?.exampleProbes
    // 一组例子逐条跑：两条都对才算对上。
    assert.equal(probe('matches')?.status, 'matched')
    assert.equal(probe('matches')?.total, 2)
    assert.equal(probes('matches')?.length, 2)
    // 有一条没对上就是没做到，并写清是哪条。
    assert.equal(probe('contradicts')?.status, 'mismatched')
    assert.equal(probe('contradicts')?.total, 2)
    assert.equal(probe('contradicts')?.failures?.[0]?.expect, 'ab')
    assert.equal(probe('contradicts')?.failures?.[0]?.actual, 'a-b')
    // 跑不起来的例子只记事实，不算红：多半是例子自己写错了。
    assert.equal(probe('broken')?.status, 'unrunnable')
    assert.equal(probes('broken')?.[0]?.exit, 1)
    assert.equal(probe('no-example'), undefined)
  } finally {
    setCommandRunner(null)
    rmSync(dir, { recursive: true, force: true })
  }
})
