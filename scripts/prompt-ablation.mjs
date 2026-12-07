// 验收员提示词的盲测执行器：按预注册的三个条件各跑 N 次，读独立尺子的通过数，按规则裁决。
// 用法：LODGE_ACTION_TOKEN=<dev token> npm run eval:ablation
// 结果写进 evals/rooms/ablation/verifier-prompt-results.md；预注册规则在同目录。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const args = process.argv.slice(2)
const option = (name, fallback) => {
  const at = args.indexOf(name)
  const value = at >= 0 ? args[at + 1] : undefined
  return typeof value === 'string' && !value.startsWith('--') ? value : fallback
}
const cases = option('--cases', 'verify-catch,hello-proof')
const reuse = args.includes('--reuse')
const runs = Math.max(1, Number(option('--runs', '3')) || 3)
const root = resolve(option('--root', '.'))
const runner = join(root, 'evals', 'rooms', 'run.mjs')
const resultsRoot = join(root, 'evals', 'rooms', 'results', 'ablation')
const reportFile = join(root, 'evals', 'rooms', 'ablation', 'verifier-prompt-results.md')
const order = ['full', 'domain', 'minimal']

if (typeof process.env.LODGE_ACTION_TOKEN !== 'string' || process.env.LODGE_ACTION_TOKEN.trim() === '') {
  console.error('需要 LODGE_ACTION_TOKEN（npm run dev 日志里那一个）')
  process.exit(2)
}

const counts = {}
const details = {}
for (const variant of order) {
  const out = join(resultsRoot, variant)
  mkdirSync(out, { recursive: true })
  const latest = join(out, 'latest.json')
  // 一题没过是结果，不是崩溃：runner 退出码会是非零，但只要 latest.json 落了就照读。
  if (!(reuse && existsSync(latest))) {
    console.log(`\n=== ${variant} · ${cases} · ${runs} 次 ===`)
    const result = spawnSync(process.execPath, [
      runner,
      '--case', cases,
      '--runs', String(runs),
      '--verifier-prompt', variant,
      '--out', out,
    ], { cwd: root, stdio: 'inherit', env: process.env })
    if (!existsSync(latest)) {
      console.error(`条件 ${variant} 没有 latest.json（exit ${result.status ?? 'signal'}）；不写裁决`)
      process.exit(result.status ?? 1)
    }
    if (result.status !== 0) console.warn(`条件 ${variant} 有未通过的房间（exit ${result.status}）；按结果继续`)
  } else {
    console.log(`\n=== ${variant} · 复用已有结果 ===`)
  }
  const summary = JSON.parse(readFileSync(latest, 'utf8'))
  counts[variant] = Number(summary.passed) || 0
  details[variant] = {
    total: Array.isArray(summary.results) ? summary.results.length : (Number(summary.runs) || 0),
    passed: counts[variant],
    p50: summary.durationMs?.p50 ?? null,
    costUsd: summary.costUsd?.total ?? null,
    byCase: (Array.isArray(summary.results) ? summary.results : []).reduce((map, row) => {
      const key = row.caseId ?? 'unknown'
      map[key] = map[key] ?? { total: 0, passed: 0 }
      map[key].total += 1
      if (row.pass === true) map[key].passed += 1
      return map
    }, {}),
  }
}

// 预注册规则：full 必须比两个更小的集合都多通过 ≥2 次；否则选 domain/minimal 中较大的那个，
// 只有 domain 比 minimal 多 ≥2 次才留 domain。平局和小于 2 次的差异都当噪声选更小的集合。
const fullWins = counts.full - counts.domain >= 2 && counts.full - counts.minimal >= 2
const domainWins = !fullWins && counts.domain - counts.minimal >= 2
const winner = fullWins ? 'full' : domainWins ? 'domain' : 'minimal'

const row = (variant) => {
  const item = details[variant]
  const byCase = Object.entries(item.byCase)
    .map(([name, value]) => `${name} ${value.passed}/${value.total}`)
    .join(' · ')
  const p50 = Number.isFinite(item.p50) ? `${Math.round(item.p50 / 1000)}s` : '—'
  const cost = Number.isFinite(item.costUsd) ? `$${item.costUsd.toFixed(4)}` : '—'
  return `| ${variant} | ${item.passed}/${item.total} | ${byCase} | ${p50} | ${cost} |`
}

const lines = [
  '# 验收员提示词盲测结果',
  '',
  `- 日期：${new Date().toISOString().slice(0, 10)}`,
  `- 条件顺序：${order.join(' → ')}（固定，避免时段偏差）`,
  `- 任务：${cases}；每条件 ${runs} 次/题`,
  '- 预注册规则见同目录 `verifier-prompt.md`。',
  '',
  '| 条件 | 通过 | 分题 | p50 | 费用 |',
  '| --- | --- | --- | --- | --- |',
  ...order.map(row),
  '',
  '## 裁决',
  '',
  `- full 是否比两个更小的集合都多通过 ≥2 次：${fullWins ? '是' : '否'}`,
  `- domain 是否比 minimal 多通过 ≥2 次：${domainWins ? '是' : '否'}`,
  `- 结论：**${winner}**`,
  '',
  winner === 'minimal'
    ? '按预注册规则，选最小的集合：通用复核教练和任务级复核帮助没有在两次以上重复里多救回两间房。'
    : winner === 'domain'
      ? '按预注册规则，保留领域块，删掉通用复核教练。'
      : '按预注册规则，保留当前完整提示词：它在两次以上重复里多通过了至少两间房。',
  '',
  '裁决只改验收提示词的默认变体，不改工具、判分或平台检查。视觉预览/像素检查块不属于被删的通用教练，保留在三个条件里。',
  '',
]
mkdirSync(join(root, 'evals', 'rooms', 'ablation'), { recursive: true })
writeFileSync(reportFile, lines.join('\n'))
console.log(`\n裁决：${winner} · ${reportFile}`)
