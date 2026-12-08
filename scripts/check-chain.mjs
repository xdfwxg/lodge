// 60 秒链路快检：只跑工作室“谁会动、这一拍去哪”的测试，不调模型、不起房间。
// 真实房间留给每天的视觉长跑；日常改链路先过这一层，避免用 13 分钟一间去试错。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const scratch = mkdtempSync(join(tmpdir(), 'lodge-chain-'))
const env = {
  ...process.env,
  CREW_WORKTREE_ROOT: join(scratch, 'worktrees'),
  CREW_WORKSPACE_ROOT: join(scratch, 'workspaces'),
  LODGE_GATE_SPOOL: join(scratch, 'gate-spool'),
}
const files = [
  'server/crew/rooms/studio/command.test.js',
  'server/crew/rooms/studio/round-gate.test.js',
  'server/crew/rooms/studio/round-gate-coverage.test.js',
  'server/crew/rooms/studio/runtime/stage.test.js',
  'server/crew/rooms/studio/runtime/service-stages.test.js',
  'server/crew/rooms/studio/runtime/planner-flow.test.js',
  'server/crew/rooms/studio/runtime/runtime.test.js',
  'server/crew/rooms/studio/runtime/review-flow.test.js',
  'server/crew/rooms/studio/runtime/integration-flow.test.js',
  'server/crew/rooms/studio/effects/queue.test.js',
  'server/crew/actions/room/round-continuation.test.js',
]
const startedAt = Date.now()
const result = spawnSync(process.execPath, [
  '--import', './scripts/test-runner.mjs',
  '--test',
  ...files,
], { cwd: root, env, stdio: 'inherit' })
const seconds = (Date.now() - startedAt) / 1000
rmSync(scratch, { recursive: true, force: true })
if (result.status !== 0) process.exit(result.status ?? 1)
if (seconds > 60) {
  console.error(`chain: ${seconds.toFixed(1)}s，超过 60 秒快检上限`)
  process.exit(1)
}
console.log(`chain: ${seconds.toFixed(1)}s（≤60s）`)
