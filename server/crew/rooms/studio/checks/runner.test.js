import assert from 'node:assert/strict'
import test from 'node:test'
import { setCommandRunner } from '../../../command-runner.js'
import { CHECK_ORIGINS, runCheck } from './runner.js'

test('every origin gets the same result shape, and only the exit code decides pass or fail', async () => {
  setCommandRunner(async ({ command }) => {
    if (command === 'pass') return { code: 0, stdout: 'ok', stderr: '', durationMs: 5 }
    if (command === 'fail') return { code: 1, stdout: '', stderr: 'bad', durationMs: 6 }
    if (command === 'slow') return { code: null, timedOut: true, stdout: '', stderr: '', durationMs: 7 }
    throw new Error('sandbox down')
  })

  const passed = await runCheck({ origin: CHECK_ORIGINS.contract, command: 'pass', cwd: '/tmp' })
  assert.deepEqual(
    { origin: passed.origin, command: passed.command, status: passed.status, exit: passed.exit },
    { origin: 'contract', command: 'pass', status: 'passed', exit: 0 },
  )
  assert.equal(passed.output, 'ok')

  const failed = await runCheck({ origin: CHECK_ORIGINS.delivered, command: 'fail', cwd: '/tmp' })
  assert.equal(failed.status, 'failed')
  assert.equal(failed.exit, 1)
  assert.match(failed.output, /bad/)

  const timeout = await runCheck({ origin: CHECK_ORIGINS.probe, command: 'slow', cwd: '/tmp' })
  assert.equal(timeout.status, 'timeout')
  assert.equal(timeout.exit, null)

  const error = await runCheck({ origin: CHECK_ORIGINS.verifier, command: 'boom', cwd: '/tmp' })
  assert.equal(error.status, 'error')
  assert.match(error.output, /sandbox down/)
})

test('an empty command or cwd is missing, not an error', async () => {
  const missing = await runCheck({ command: '   ', cwd: '/tmp' })
  assert.equal(missing.status, 'missing')
  assert.equal(missing.origin, 'verifier')
})
