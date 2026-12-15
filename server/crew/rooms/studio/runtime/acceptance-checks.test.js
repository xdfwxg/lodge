import assert from 'node:assert/strict'
import { exec } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
  meta: { stage: 0, proof: { outcomeChecks: checks }, ...overrides },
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


test('a non-git workspace does not fake a baseline from its current copy', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lodge-plain-baseline-'))
  registerWorkspaceProvider('plain-baseline-test', {
    capabilities: () => ({ vcs: 'none' }),
    isolatedCopy: () => ({ path: dir }),
    removeIsolatedCopy: () => {},
  })
  try {
    const results = await runAcceptance({
      room: { repoPath: dir, workspace: { provider: 'plain-baseline-test' } },
      baseRef: 'base',
      checks: [{ id: 'one', statement: 'A', command: 'node ok.mjs' }],
      runCommand: () => ({ status: 'passed', exit: 0, output: 'ok' }),
    })
    assert.equal(results[0].baseline, 'unknown')
    assert.equal(results[0].vacuous, undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('contract expectations are not executed; only the executor command runs', async () => {
  // 期望归规划师，命令归执行官：规划师写的 input/expect 只作为验收员对照的期望，平台不执行。
  const dir = mkdtempSync(join(tmpdir(), 'lodge-expect-'))
  writeFileSync(join(dir, 'ok.mjs'), 'console.log("ok")\n')
  registerWorkspaceProvider('expect-test', {
    capabilities: () => ({}),
    isolatedCopy: () => ({ path: dir }),
    removeIsolatedCopy: () => {},
  })
  const run = promisify(exec)
  const commands = []
  setCommandRunner(async ({ cwd, command }) => {
    commands.push(command)
    try {
      const { stdout, stderr } = await run(command, { cwd, timeout: 10_000 })
      return { code: 0, timedOut: false, stdout, stderr, durationMs: 0 }
    } catch (error) {
      return { code: Number.isInteger(error?.code) ? error.code : null, timedOut: error?.killed === true, stdout: String(error?.stdout ?? ''), stderr: String(error?.stderr ?? ''), durationMs: 0 }
    }
  })
  try {
    const results = await runAcceptance({
      room: { repoPath: dir, workspace: { provider: 'expect-test' } },
      behavior: 'preserve',
      checks: [{ id: 'one', statement: 'A', command: 'node ok.mjs', examples: [{ input: 'touch sentinel', expect: 'never' }] }],
    })
    assert.deepEqual(commands, ['node ok.mjs'])
    assert.equal(results[0].status, 'passed')
    assert.equal(results[0].exampleProbe, undefined)
    assert.equal(existsSync(join(dir, 'sentinel')), false)
  } finally {
    setCommandRunner(null)
    rmSync(dir, { recursive: true, force: true })
  }
})
