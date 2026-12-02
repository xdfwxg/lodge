// 受控 git 端点：clone / status / commit 在声明根内跑通；根外目录和指向根外的参数被拒；
// 超时连整个进程组一起收掉。
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = dirname(fileURLToPath(import.meta.url))
const bin = process.env.LODGE_BASE_RS_BIN ?? join(dir, 'target', 'debug', process.platform === 'win32' ? 'lodge-base-slice.exe' : 'lodge-base-slice')
const port = 21900 + Math.floor(Math.random() * 300)
const baseUrl = `http://127.0.0.1:${port}`
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const root = mkdtempSync(join(tmpdir(), 'lodge-git-root-'))
const dataDir = mkdtempSync(join(tmpdir(), 'lodge-git-data-'))
// 系统临时目录本身就是声明根（一次性副本在那里）；根外要用 HOME 下的目录。
const outside = mkdtempSync(join(homedir(), '.lodge-git-outside-'))
let foreign = null
const work = join(root, 'work')
const source = join(root, 'source')
const clone = join(root, 'clone')
mkdirSync(work, { recursive: true })

// 时间超时用一个假 git：它用 argv 里的标记文件报出自己拉起的子进程，然后一直等。
const shim = join(root, 'bin')
mkdirSync(shim, { recursive: true })
const fake = join(shim, 'git')
const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
writeFileSync(fake, `#!/bin/sh\nif [ "$1" = "hang" ]; then\n  sleep 30 &\n  echo $! > "$2"\n  wait\nfi\nexec "${realGit}" "$@"\n`)
chmodSync(fake, 0o755)

// 源仓库是本机测试自己造的，不走被测端点。
const local = (cwd, args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@localhost', ...args], { cwd, encoding: 'utf8' })
mkdirSync(source, { recursive: true })
local(source, ['init', '-q'])
writeFileSync(join(source, 'README.md'), '# source\n')
local(source, ['add', 'README.md'])
local(source, ['commit', '-q', '-m', 'initial'])

const child = spawn(bin, ['--port', String(port), '--db', join(dataDir, 'base.db')], {
  stdio: ['ignore', 'inherit', 'inherit'],
  env: { ...process.env, LODGE_WORK_ROOTS: root, PATH: `${shim}:${process.env.PATH}` },
})

const waitFor = async (check, label, tries = 100) => {
  for (let i = 0; i < tries; i += 1) {
    if (await check()) return
    await sleep(100)
  }
  throw new Error(`timeout: ${label}`)
}

const git = async (payload, { timeoutMs = 30_000 } = {}) => {
  const response = await fetch(`${baseUrl}/api/sandbox/git`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  })
  return { status: response.status, payload: await response.json() }
}

try {
  await waitFor(async () => {
    try {
      return (await fetch(`${baseUrl}/api/health`)).ok
    } catch {
      return false
    }
  }, 'health')

  // 1. clone：源和目的都在声明根内。
  const cloned = await git({ work, args: ['clone', '--quiet', '--no-hardlinks', source, clone] })
  assert.equal(cloned.status, 200)
  assert.equal(cloned.payload.code, 0, cloned.payload.stderr)
  assert.ok(existsSync(join(clone, 'README.md')))
  assert.ok(existsSync(join(clone, '.git')))

  // 2. status：常规参数原样带回。
  const status = await git({ work: clone, args: ['status', '--porcelain'] })
  assert.equal(status.status, 200)
  assert.equal(status.payload.code, 0, status.payload.stderr)
  assert.equal(status.payload.stdout, '')

  // 3. 提交：产品用的身份参数被放行，提交真的落进副本。
  writeFileSync(join(clone, 'note.txt'), 'hello\n')
  const staged = await git({ work: clone, args: ['add', '-A', '--', '.'] })
  assert.equal(staged.payload.code, 0, staged.payload.stderr)
  const committed = await git({
    work: clone,
    args: ['-c', 'user.name=Lodge', '-c', 'user.email=lodge@localhost', 'commit', '-q', '-m', 'note'],
  })
  assert.equal(committed.payload.code, 0, committed.payload.stderr)
  const head = await git({ work: clone, args: ['rev-parse', 'HEAD'] })
  assert.equal(head.payload.code, 0)
  assert.match(head.payload.stdout.trim(), /^[0-9a-f]{40}$/)

  // 4. 根外目录被拒，并说清允许的根。
  const outsideWork = await git({ work: outside, args: ['status'] })
  assert.equal(outsideWork.status, 403)
  assert.match(String(outsideWork.payload?.error ?? ''), /允许的根/)

  // 5. argv 指到根外的绝对路径被拒；声明根内的绝对路径放行。
  const escaped = await git({ work: clone, args: ['show', `${outside}/README`] })
  assert.equal(escaped.status, 403)
  assert.match(String(escaped.payload?.error ?? ''), /声明根外/)
  const inside = await git({ work: clone, args: ['--git-dir', join(clone, '.git'), 'rev-parse', 'HEAD'] })
  assert.equal(inside.status, 200)
  assert.equal(inside.payload.code, 0, inside.payload.stderr)

  // 5b. 源仓库在声明根外：不声明就拒绝，按次声明这个根才放行（用户选的文件夹可以在任何地方）。
  foreign = mkdtempSync(join(homedir(), '.lodge-git-foreign-'))
  local(foreign, ['init', '-q'])
  writeFileSync(join(foreign, 'README.md'), '# foreign\n')
  local(foreign, ['add', 'README.md'])
  local(foreign, ['commit', '-q', '-m', 'initial'])
  const foreignClone = join(root, 'clone-foreign')
  const undeclared = await git({ work, args: ['clone', '--quiet', foreign, foreignClone] })
  assert.equal(undeclared.status, 403)
  const declaredRoot = await git({ work, roots: [foreign], args: ['clone', '--quiet', foreign, foreignClone] })
  assert.equal(declaredRoot.status, 200)
  assert.equal(declaredRoot.payload.code, 0, declaredRoot.payload.stderr)
  assert.ok(existsSync(join(foreignClone, 'README.md')))

  // 6. 超时连整组一起杀：假 git 留下的子进程在超时后也不在了。
  const marker = join(root, 'grandchild.pid')
  const hung = await git({ work: clone, args: ['hang', marker], timeoutMs: 1_000 }, { timeoutMs: 20_000 })
  assert.equal(hung.status, 200)
  assert.equal(hung.payload.timedOut, true)
  assert.ok(hung.payload.durationMs < 5_000)
  const grandchild = Number(readFileSync(marker, 'utf8').trim())
  await sleep(500)
  assert.throws(() => process.kill(grandchild, 0), /ESRCH/, '孙进程应当被整组收掉')

  console.log('base-rs sandbox git: ok')
} finally {
  child.kill('SIGTERM')
  rmSync(root, { recursive: true, force: true })
  rmSync(dataDir, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
  rmSync(foreign, { recursive: true, force: true })
}
