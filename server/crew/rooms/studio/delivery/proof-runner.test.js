import assert from 'node:assert/strict'
import { exec } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { setCommandRunner } from '../../../command-runner.js'
import { runProof, runProofs } from './proof-runner.js'

// 测试里用本地执行代替基座；生产里这个端口由组合根设为基座的受限执行。
const execAsync = promisify(exec)
setCommandRunner(async ({ cwd, command }) => {
  const startedAt = Date.now()
  try {
    const { stdout, stderr } = await execAsync(command, { cwd, timeout: 120_000, maxBuffer: 10 * 1024 * 1024 })
    return { code: 0, timedOut: false, stdout, stderr, durationMs: Date.now() - startedAt }
  } catch (error) {
    return {
      code: Number.isInteger(error?.code) ? error.code : null,
      timedOut: error?.killed === true,
      stdout: String(error?.stdout ?? ''),
      stderr: String(error?.stderr ?? ''),
      durationMs: Date.now() - startedAt,
    }
  }
})

const setup = ({ script = null, vcs = 'none' } = {}) => {
  const source = mkdtempSync(join(tmpdir(), 'lodge-proof-src-'))
  if (script !== null) writeFileSync(join(source, 'verify.mjs'), script)
  const provider = {
    capabilities: () => ({ vcs }),
    isolatedCopy: ({ source: from }) => {
      const root = mkdtempSync(join(tmpdir(), 'lodge-proof-copy-'))
      const path = join(root, 'repo')
      mkdirSync(path, { recursive: true })
      cpSync(from, path, { recursive: true })
      return { root, path }
    },
    removeIsolatedCopy: ({ copy }) => rmSync(copy.root, { recursive: true, force: true }),
  }
  return { source, provider }
}

test('a green command proof becomes a verified run', async () => {
  const ctx = setup({ script: 'console.log("all green")\n' })
  try {
    const run = await runProof({
      room: { repoPath: ctx.source },
      provider: ctx.provider,
      proof: { kind: 'command', entry: 'node verify.mjs' },
    })
    assert.equal(run.status, 'verified')
    assert.equal(run.exit, 0)
    assert.match(run.output, /all green/)
    assert.match(run.entries[0].stdoutHash, /^sha256:[0-9a-f]{64}$/)
  } finally {
    rmSync(ctx.source, { recursive: true, force: true })
  }
})

test('a non-git proof does not fake a baseline from its current copy', async () => {
  const ctx = setup({ script: 'console.log("all green")\n' })
  try {
    const run = await runProof({
      room: { repoPath: ctx.source },
      provider: ctx.provider,
      baseRef: 'base',
      proof: { kind: 'command', entry: 'node verify.mjs' },
    })
    assert.equal(run.status, 'verified')
    assert.equal(run.weak, false)
    assert.equal(run.entries[0].baseline, 'unknown')
  } finally {
    rmSync(ctx.source, { recursive: true, force: true })
  }
})

test('a proof may not depend on the member private .lodge directory', async () => {
  const ctx = setup()
  try {
    const run = await runProof({
      room: { repoPath: ctx.source },
      provider: ctx.provider,
      proof: { kind: 'command', entry: 'node .lodge/proof/c3.mjs' },
    })
    assert.equal(run.status, 'invalid')
    assert.match(run.error, /\.lodge/)
  } finally {
    rmSync(ctx.source, { recursive: true, force: true })
  }
})

test('a red step fails the proof even when the entry is green', async () => {
  const ctx = setup({ script: 'console.log("all green")\n' })
  try {
    const run = await runProof({
      room: { repoPath: ctx.source },
      provider: ctx.provider,
      proof: {
        kind: 'command',
        entry: 'node verify.mjs',
        steps: [{ run: 'node -e "process.exit(3)"', outcomes: ['c1'] }],
      },
    })
    assert.equal(run.status, 'failed')
    assert.match(run.error, /step 没跑绿/)
    assert.equal(run.steps[0].status, 'failed')
    assert.deepEqual(run.outcomeChecks, [{ outcomeId: 'c1', command: 'node -e "process.exit(3)"' }])
  } finally {
    rmSync(ctx.source, { recursive: true, force: true })
  }
})

test('a failing proof keeps its exit and output', async () => {
  const ctx = setup({ script: 'console.error("missing section")\nprocess.exit(2)\n' })
  try {
    const run = await runProof({
      room: { repoPath: ctx.source },
      provider: ctx.provider,
      proof: { kind: 'command', entry: 'node verify.mjs' },
    })
    assert.equal(run.status, 'failed')
    assert.equal(run.exit, 2)
    assert.match(run.output, /missing section/)
  } finally {
    rmSync(ctx.source, { recursive: true, force: true })
  }
})

test('no submitted proof is missing, and unsupported evidence is not executed', async () => {
  const ctx = setup()
  try {
    const missing = await runProof({ room: { repoPath: ctx.source }, provider: ctx.provider })
    assert.equal(missing.status, 'missing')
    const unsupported = await runProof({
      room: { repoPath: ctx.source },
      provider: ctx.provider,
      proof: { kind: 'visual', summary: '截图在附件里' },
    })
    assert.equal(unsupported.status, 'unsupported')
    assert.equal(unsupported.kind, 'visual')
  } finally {
    rmSync(ctx.source, { recursive: true, force: true })
  }
})

test('parallel command proofs are combined into one stage proof', async () => {
  const ctx = setup({ script: 'console.log("ok")\n' })
  try {
    const run = await runProofs({
      room: { repoPath: ctx.source },
      provider: ctx.provider,
      proofs: [
        { kind: 'command', entry: 'node verify.mjs', steps: [{ run: 'node verify.mjs', outcomes: ['c1'] }] },
        { kind: 'command', entry: 'node verify.mjs', steps: [{ run: 'node verify.mjs', outcomes: ['c2'] }] },
      ],
    })
    assert.equal(run.status, 'verified')
    assert.equal(run.entries.length, 2)
    assert.deepEqual(run.outcomeChecks.map(item => item.outcomeId), ['c1', 'c2'])
  } finally {
    rmSync(ctx.source, { recursive: true, force: true })
  }
})

test('a proof that also passes before the change is weak unless the step preserves behavior', async () => {
  const delivered = mkdtempSync(join(tmpdir(), 'lodge-proof-delivered-'))
  const before = mkdtempSync(join(tmpdir(), 'lodge-proof-before-'))
  const copyOf = from => {
    const root = mkdtempSync(join(tmpdir(), 'lodge-proof-copy-'))
    const path = join(root, 'repo')
    mkdirSync(path, { recursive: true })
    cpSync(from, path, { recursive: true })
    return { root, path }
  }
  const provider = {
    capabilities: () => ({ vcs: 'git' }),
    isolatedCopy: ({ ref }) => copyOf(ref === 'base' ? before : delivered),
    removeIsolatedCopy: ({ copy }) => rmSync(copy.root, { recursive: true, force: true }),
  }
  try {
    const changed = await runProof({
      room: { repoPath: delivered },
      provider,
      ref: 'head',
      baseRef: 'base',
      behavior: 'change',
      proof: { kind: 'command', entry: 'node -e "process.exit(0)"' },
    })
    assert.equal(changed.status, 'verified')
    assert.equal(changed.weak, true)
    const preserved = await runProof({
      room: { repoPath: delivered },
      provider,
      ref: 'head',
      baseRef: 'base',
      behavior: 'preserve',
      proof: { kind: 'command', entry: 'node -e "process.exit(0)"' },
    })
    assert.equal(preserved.weak, false)
  } finally {
    rmSync(delivered, { recursive: true, force: true })
    rmSync(before, { recursive: true, force: true })
  }
})

test('a proof that fails before the change proves the change', async () => {
  const delivered = mkdtempSync(join(tmpdir(), 'lodge-proof-delivered-'))
  const before = mkdtempSync(join(tmpdir(), 'lodge-proof-before-'))
  const copyOf = from => {
    const root = mkdtempSync(join(tmpdir(), 'lodge-proof-copy-'))
    const path = join(root, 'repo')
    mkdirSync(path, { recursive: true })
    cpSync(from, path, { recursive: true })
    return { root, path }
  }
  const provider = {
    capabilities: () => ({ vcs: 'git' }),
    isolatedCopy: ({ ref }) => copyOf(ref === 'base' ? before : delivered),
    removeIsolatedCopy: ({ copy }) => rmSync(copy.root, { recursive: true, force: true }),
  }
  try {
    writeFileSync(join(delivered, 'verify.mjs'), 'process.exit(0)\n')
    writeFileSync(join(before, 'verify.mjs'), 'process.exit(1)\n')
    const run = await runProof({
      room: { repoPath: delivered },
      provider,
      ref: 'head',
      baseRef: 'base',
      behavior: 'change',
      proof: { kind: 'command', entry: 'node verify.mjs' },
    })
    assert.equal(run.status, 'verified')
    assert.equal(run.weak, false)
    assert.equal(run.entries[0].baseline, 'failed')
  } finally {
    rmSync(delivered, { recursive: true, force: true })
    rmSync(before, { recursive: true, force: true })
  }
})
