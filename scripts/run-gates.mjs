// 按 scripts/gates.mjs 的清单顺序跑门禁，任何一步失败就停下并说明是哪一步。
// check:done 和 check:ci 都走这里：清单只有一份，差别只有 macOS 专属步骤。
import { spawnSync } from 'node:child_process'
import { gatesFor } from './gates.mjs'

const ci = process.argv.includes('--ci')
const steps = gatesFor({ ci })

for (const [index, step] of steps.entries()) {
  const [script, ...args] = step.split(' ')
  console.log(`\n▸ [${index + 1}/${steps.length}] ${step}`)
  const result = spawnSync('npm', ['run', script, ...args], { stdio: 'inherit', env: process.env })
  if (result.status !== 0) {
    console.error(`\n门禁没过：${step}（第 ${index + 1}/${steps.length} 步）`)
    process.exit(result.status ?? 1)
  }
}

console.log(`\n门禁全过：${steps.length} 步`)
