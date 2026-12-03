// 评测结果的持续指标：只读 eval 已经记下的事实，不往生产路径加埋点。
// 口径：
// - 被停：一条 turn_stopped 消息（驱动停下或没有交回）。
// - 续跑：被停过的房间最终交付。
// - 重复派工：同一个交接键（阶段、发起人、对象、原因、父交接）出现第二条 assignment。
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))

const sum = values => values.reduce((total, value) => total + (Number(value) || 0), 0)

export const computeMetrics = (results = []) => {
  const runs = Array.isArray(results) ? results.filter(item => item !== null && typeof item === 'object') : []
  const stopped = runs.filter(item => Number(item.stops) > 0)
  const recovered = stopped.filter(item => item.recovered === true)
  const assignments = sum(runs.map(item => item.assignments))
  const duplicates = sum(runs.map(item => item.duplicateDispatches))
  return {
    runs: runs.length,
    stoppedRuns: stopped.length,
    recoveredRuns: recovered.length,
    // 没有被停过就没有分母：报 null，不报 100% 冒充成绩。
    recoveryRate: stopped.length === 0 ? null : recovered.length / stopped.length,
    assignments,
    duplicateDispatches: duplicates,
    duplicateRate: assignments === 0 ? 0 : duplicates / assignments,
  }
}

const percent = value => value === null ? '—' : `${Math.round(value * 100)}%`

const main = () => {
  const args = process.argv.slice(2)
  const option = (name, fallback) => {
    const at = args.indexOf(name)
    const value = at >= 0 ? args[at + 1] : undefined
    return typeof value === 'string' && !value.startsWith('--') ? value : fallback
  }
  const file = resolve(option('--file', join(root, 'results', 'latest.json')))
  const summary = JSON.parse(readFileSync(file, 'utf8'))
  const metrics = computeMetrics(summary.results ?? [])
  if (args.includes('--json')) {
    console.log(JSON.stringify(metrics, null, 2))
    return
  }
  console.log(`来源：${file}`)
  console.log(`运行：${metrics.runs} 次，被停 ${metrics.stoppedRuns} 次`)
  console.log(`续跑率：${percent(metrics.recoveryRate)}（${metrics.recoveredRuns}/${metrics.stoppedRuns}）`)
  console.log(`重复派工：${metrics.duplicateDispatches}/${metrics.assignments}（${percent(metrics.duplicateRate)}）`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
