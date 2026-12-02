// 按 scripts/gates.mjs 的清单顺序跑门禁，任何一步失败就停下并说明是哪一步。
// check:done 和 check:ci 都走这里：清单只有一份，差别只有 macOS 专属步骤。
// `--staged`（提交钩子用）按暂存区改动跳过无关的重步骤；读不到改动时照旧跑全套。
// 默认每步一行摘要，只有失败时打印该步输出的最后一段；`--verbose` 打全量。
import { spawnSync } from 'node:child_process'
import { gatesFor, isBlockingStep } from './gates.mjs'
import { stepsForStaged } from './gate-scope.mjs'

const ci = process.argv.includes('--ci')
const staged = process.argv.includes('--staged')
const verbose = process.argv.includes('--verbose')
const strict = process.argv.includes('--strict')
const FAILURE_TAIL = 120
const stagedFiles = staged
  ? String(process.env.LODGE_STAGED_FILES ?? '').split('\n').map(line => line.trim()).filter(Boolean)
  : []
const steps = staged ? stepsForStaged(stagedFiles, { ci }) : gatesFor({ ci })
if (staged) {
  const skipped = gatesFor({ ci }).filter(step => !steps.includes(step))
  if (skipped.length > 0) console.log(`\n按暂存区改动跳过：${skipped.join('、')}`)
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
  })
  const seconds = ((Date.now() - startedAt) / 1000).toFixed(1)
  if (verbose) {
    if (result.stdout) process.stdout.write(result.stdout)
    if (result.stderr) process.stderr.write(result.stderr)
  }
  if (result.error !== undefined) {
    console.error(`\n门禁没过：${step}（第 ${index + 1}/${steps.length} 步，${result.error.message}）`)
    process.exit(1)
  }
  if (result.status !== 0) {
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
    if (!verbose && output.trim() !== '') {
      console.error(`\n── ${step} 的输出（最后 ${FAILURE_TAIL} 行）──`)
      console.error(tailOf(output, FAILURE_TAIL))
    }
    if (strict || isBlockingStep(step)) {
      console.error(`\n门禁没过：${step}（第 ${index + 1}/${steps.length} 步）`)
      process.exit(result.status ?? 1)
    }
    // 建议项：照跑、照报告，不拦合并；GitHub 上以 warning 注解出现。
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
