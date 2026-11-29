import assert from 'node:assert/strict'
import test from 'node:test'
import { runSuiteChecks } from './suite-run.js'

const provider = () => ({
  isolatedCopy: () => ({ root: '/tmp/lodge-suite-run', path: '/tmp/lodge-suite-run/repo' }),
  removeIsolatedCopy: () => {},
})

const suite = [
  { statement: '能跑', command: 'ok' },
  { statement: '空格变 -', command: 'bad' },
]

test('the suite runs in a clean copy and returns each check result', async () => {
  const results = await runSuiteChecks({
    room: { repoPath: '/repo' },
    suite,
    provider: provider(),
    run: async ({ command }) => (
      command === 'ok' ? { status: 'passed', exit: 0 } : { status: 'failed', exit: 1 }
    ),
  })
  assert.deepEqual(results.map(item => item.status), ['passed', 'failed'])
  assert.equal(results[1].command, 'bad')
})

test('the suite is capped so planning does not run everything', async () => {
  let calls = 0
  const results = await runSuiteChecks({
    room: { repoPath: '/repo' },
    suite: Array.from({ length: 12 }, (_, index) => ({ statement: `s${index}`, command: `c${index}` })),
    limit: 8,
    provider: provider(),
    run: async () => { calls += 1; return { status: 'passed', exit: 0 } },
  })
  assert.equal(results.length, 8)
  assert.equal(calls, 8)
})

test('an empty suite or no workspace is a quiet no-op', async () => {
  assert.deepEqual(await runSuiteChecks({ room: { repoPath: '/repo' }, suite: [] }), [])
  const results = await runSuiteChecks({
    room: { repoPath: '/repo' },
    suite,
    provider: { },
    run: async () => ({ status: 'passed', exit: 0 }),
  })
  assert.deepEqual(results.map(item => item.status), ['unknown', 'unknown'])
})
