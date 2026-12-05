import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { E2E_SPEC_PATTERN, NODE_TEST_PATTERNS, emptyTestBodies } from './test-globs.mjs'
import { gateScripts } from './gates.mjs'
import { bareTestNames, linkedTests } from './acceptance-links.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const doc = readFileSync(resolve(root, 'docs/bots.md'), 'utf8')
const start = doc.indexOf('## 验收与真实运行')
const end = start < 0 ? -1 : doc.indexOf('\n## ', start + 1)
const matrix = start < 0 ? '' : doc.slice(start, end < 0 ? undefined : end)
const tests = linkedTests(matrix)
const bare = bareTestNames(tests)

// 和 npm test / playwright.config.mjs / base:rs:test 的入口保持一致：验收表里的用例必须真的会被某个门禁跑到。
// 基座那套是独立脚本（自带 assert、需要先构建二进制），不算 node:test 文件，由 base:rs:test 跑。
const scripts = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).scripts ?? {}
// “被门禁跑到”按 check:done 的真实闭包算：出现在某个没人引用的 npm 脚本里不算。
// 以前就是按“任何 base:rs:* 脚本”算的，于是验收表把 23 条基座测试记成已覆盖，而门禁根本没跑它们。
const gateClosure = [...gateScripts(scripts)].map(name => scripts[name] ?? '').join(' && ')
const isBaseTest = file => /^base-rs\/[^/]+\.test\.mjs$/.test(file) && gateClosure.includes(file)
// 真实模型 / 浸泡型用例按需跑，不进 check:done（要密钥、要几十分钟）。它们可以出现在验收表里，
// 但必须在这里点名：新增一条只写进验收表而不登记，门禁仍然红——不会再有“记成已覆盖却没人跑”。
const REAL_RUN = new Set([
  'base-rs/pi-faults.test.mjs',
  'base-rs/claude-real.test.mjs',
  'base-rs/codex-real.test.mjs',
  'base-rs/soak.test.mjs',
  'base-rs/mcp-approval.test.mjs',
  'base-rs/codex-mcp-real.test.mjs',
  'base-rs/codex-egress-real.test.mjs',
])
const isRealRun = file => REAL_RUN.has(file)
const isRunnable = file => NODE_TEST_PATTERNS.some(pattern => pattern.test(file)) || E2E_SPEC_PATTERN.test(file) || isBaseTest(file)

const missing = []
const empty = []
const notRunnable = []
const notLinkedToGate = []
const gateFiles = new Set()

for (const file of tests) {
  const path = resolve(root, file)
  if (!existsSync(path)) {
    missing.push(file)
    continue
  }
  const source = readFileSync(path, 'utf8')
  if (isBaseTest(file) || isRealRun(file)) {
    if (!/\bassert\./.test(source)) notRunnable.push(file)
  } else if (!/\btest\s*\(/.test(source)) {
    notRunnable.push(file)
  }
  if (isRealRun(file)) continue
  // 空测试体（`test('x', () => {})`）也算没跑东西：门禁只认“有断言”。
  if (!isBaseTest(file) && emptyTestBodies(source).length > 0) empty.push(file)
  if (source.trim() === '') empty.push(file)
  if (!isRunnable(file) && !isRealRun(file)) notLinkedToGate.push(file)
  else gateFiles.add(file)
}

if (tests.length === 0) console.error('FAIL acceptance table references no tests')
if (bare.length > 0) console.error(`FAIL test references must be repo-relative paths:\n${bare.join('\n')}`)
if (missing.length > 0) console.error(`FAIL missing test files:\n${missing.join('\n')}`)
if (empty.length > 0) console.error(`FAIL tests with no assertion:\n${empty.join('\n')}`)
if (notRunnable.length > 0) console.error(`FAIL test files with no test():\n${notRunnable.join('\n')}`)
if (notLinkedToGate.length > 0) console.error(`FAIL files not picked up by npm test or Playwright:\n${notLinkedToGate.join('\n')}`)
if (tests.length === 0 || bare.length > 0 || missing.length > 0 || empty.length > 0 || notRunnable.length > 0 || notLinkedToGate.length > 0) {
  process.exit(1)
}

// Node 单测在这里真跑一遍；Playwright spec 由 test:ui 跑。
const nodeTests = [...gateFiles].filter(file => !file.endsWith('.spec.mjs') && !file.startsWith('base-rs/'))
const workRoot = mkdtempSync(join(tmpdir(), 'lodge-acceptance-'))
// 和 npm test 同一套测试预载：命令执行端口指向本地 exec，而不是生产里的基座。
const preload = new URL('./test-runner.mjs', import.meta.url).href
const run = spawnSync(process.execPath, ['--import', preload, '--test', ...nodeTests], {
  cwd: root,
  encoding: 'utf8',
  timeout: 300_000,
  env: {
    ...process.env,
    CREW_WORKTREE_ROOT: join(workRoot, 'worktrees'),
    CREW_WORKSPACE_ROOT: join(workRoot, 'workspaces'),
  },
})
rmSync(workRoot, { recursive: true, force: true })

if (run.status !== 0) {
  const tail = `${run.stdout ?? ''}\n${run.stderr ?? ''}`.trim().split('\n').slice(-60).join('\n')
  console.error(`FAIL linked behaviour tests:\n${tail}`)
  process.exit(1)
}

const baseTests = [...gateFiles].filter(file => isBaseTest(file))
const specs = gateFiles.size - nodeTests.length - baseTests.length
const realRuns = tests.filter(file => isRealRun(file))
console.log(`acceptance: ${gateFiles.size} linked tests; ${nodeTests.length} ran here and passed, ${specs} run in test:ui, ${baseTests.length} in base:rs:test; ${realRuns.length} need real runs (not in check:done)`)
