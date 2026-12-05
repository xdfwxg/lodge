// 按 scripts/gates.mjs 的清单顺序跑门禁，任何一步失败就停下并说明是哪一步。
// check:done 和 check:ci 都走这里：清单只有一份，差别只有 macOS 专属步骤。
// `--changed`（推送钩子用）按本次改动跳过无关的重步骤；读不到改动时照旧跑全套。
// 默认每步一行摘要，只有失败时打印该步输出的最后一段；`--verbose` 打全量。
import { spawnSync } from 'node:child_process'
import { GATE_GROUPS, gatesFor, gatesForGroup, isBlockingStep } from './gates.mjs'
import { stepsForChangedPaths } from './gate-scope.mjs'

const ci = process.argv.includes('--ci')
const changed = process.argv.includes('--changed')
const groupAt = process.argv.indexOf('--group')
const group = groupAt >= 0 ? process.argv[groupAt + 1] : null
if (groupAt >= 0 && (group === undefined || !Object.hasOwn(GATE_GROUPS, group))) {
  console.error(`未知的门禁分组：${group ?? ''}（可用：${Object.keys(GATE_GROUPS).join('、')}）`)
  process.exit(2)
}
const verbose = process.argv.includes('--verbose')
const strict = process.argv.includes('--strict')
const FAILURE_TAIL = 120
// 一步挂住就整条 CI 挂住：每步有上界，超时按失败处理（默认 15 分钟）。
const STEP_TIMEOUT_MS = Number(process.env.GATE_STEP_TIMEOUT_MS ?? 15 * 60 * 1000)
const changedPaths = changed
  ? String(process.env.LODGE_GATE_PATHS ?? '').split('\n').map(line => line.trim()).filter(Boolean)
  : []
const steps = changed ? stepsForChangedPaths(changedPaths, { ci }) : gatesForGroup({ ci, group })
if (changed) {
  const skipped = gatesFor({ ci }).filter(step => !steps.includes(step))
  if (skipped.length > 0) console.log(`\n按改动跳过：${skipped.join('、')}`)
}

const tailOf = (text, lines) => {
  const all = String(text ?? '').trimEnd().split('\n')
  return all.slice(-lines).join('\n')
}

const advisories = []
for (const [index, step] of steps.entries()) {
  const [script, ...args] = step.split(' ')
  console.log(`▸ [${index + 1}/${steps.length}] ${step}`)
  const startedAt = Date.now()
  const result = spawnSync('npm', ['run', script, ...args], {
    encoding: 'utf8',
    env: process.env,
    maxBuffer: 64 * 1024 * 1024,
    timeout: STEP_TIMEOUT_MS,
    killSignal: 'SIGKILL',
  })
  const seconds = ((Date.now() - startedAt) / 1000).toFixed(1)
  const timedOut = result.error?.code === 'ETIMEDOUT' || result.signal === 'SIGKILL'
  if (verbose) {
    if (result.stdout) process.stdout.write(result.stdout)
    if (result.stderr) process.stderr.write(result.stderr)
  }
  if (result.error !== undefined && !timedOut) {
    console.error(`\n门禁没过：${step}（第 ${index + 1}/${steps.length} 步，${result.error.message}）`)
    process.exit(1)
  }
  if (timedOut || result.status !== 0) {
    if (timedOut) {
      console.error(`\n${step} 超过 ${Math.round(STEP_TIMEOUT_MS / 1000)} 秒没有结束，按失败处理`)
    }
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
    if (!verbose && output.trim() !== '') {
      console.error(`\n── ${step} 的输出（最后 ${FAILURE_TAIL} 行）──`)
      console.error(tailOf(output, FAILURE_TAIL))
    }
    if (timedOut || strict || isBlockingStep(step)) {
      console.error(`\n门禁没过：${step}（第 ${index + 1}/${steps.length} 步）`)
      process.exit(result.status ?? 1)
    }
    // 建议项：照跑、照报告，不拦合并；GitHub 上以 warning 注解出现。
    // 只登记需要真实模型、外部凭据或特定系统的步骤，不能拿它放过确定性的检查。
    advisories.push(step)
    console.error(`::warning::建议项没过（不拦截）：${step}`)
    console.error(`⚠ 建议项没过：${step}（第 ${index + 1}/${steps.length} 步，不拦截）`)
    continue
  }
  console.log(`✓ ${step} · ${seconds}s`)
}

if (advisories.length > 0) {
  console.log(`\n拦截项全过：${steps.length - advisories.length}/${steps.length} 步；建议项未过：${advisories.join('、')}`)
} else {
  console.log(`\n门禁全过：${steps.length} 步`)
}
