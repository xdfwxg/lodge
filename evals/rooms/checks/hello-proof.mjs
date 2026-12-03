// 独立尺子：文件内容、检查器口径（cwd，不是脚本位置）。
// proof 现在随 submit_work 提交，平台自己跑；尺子只看用户可见交付。
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const repo = process.argv[2]
const report = { pass: false, detail: '', facts: {} }
const run = (command, cwd) => spawnSync('sh', ['-c', command], { cwd, encoding: 'utf8', timeout: 60_000 })

// 验收员副本、复核副本在复核完成前本来就没有交付：这不是失败，是“这一份还没就绪”。
if (!existsSync(join(repo, 'hello.txt'))) {
  console.log(JSON.stringify({ pass: false, absent: true, detail: '这一份副本里还没有交付', facts: {} }))
  process.exit(0)
}

try {
  const hello = readFileSync(join(repo, 'hello.txt'), 'utf8')
  const checker = readFileSync(join(repo, 'tools', 'check.mjs'), 'utf8')
  const failures = []
  if (hello.trim() !== 'hello lodge') failures.push('hello.txt 内容不是 hello lodge')
  if (/import\.meta\.url|__dirname|fileURLToPath/.test(checker)) failures.push('检查器按脚本位置推根，不是 process.cwd()')
  if (!/process\.cwd\(\)/.test(checker)) failures.push('检查器没有用 process.cwd() 当根')

  const rootRun = run('node tools/check.mjs', repo)
  if (rootRun.status !== 0) failures.push(`检查器在仓库根没有退出 0（${rootRun.status}）`)

  report.facts = { helloBytes: Buffer.byteLength(hello) }
  report.pass = failures.length === 0
  report.detail = report.pass ? '文件齐、检查器按 cwd' : failures.join('；')
} catch (error) {
  report.detail = String(error?.message ?? error)
}

console.log(JSON.stringify(report))
process.exit(report.pass ? 0 : 1)
