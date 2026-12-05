// 推送前的门禁：小改动只跑 npm test；其余交给 check:done --changed 裁剪步骤。
// 标签推送不在这里跑（发版工作流自己跑完整清单）；读不到范围时按空路径处理，也就是全跑。
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const ZERO = /^0+$/

// Git 通过标准输入给 pre-push 每行四个字段：本地 ref、本地 sha、远端 ref、远端 sha。
export const parsePushLines = text => String(text)
  .split('\n')
  .map(line => line.trim())
  .filter(Boolean)
  .map(line => line.split(/\s+/))
  .filter(parts => parts.length === 4)
  .map(([localRef, localSha, remoteRef, remoteSha]) => ({ localRef, localSha, remoteRef, remoteSha }))

export const pushRanges = (lines, git) => {
  const ranges = []
  let incomplete = false
  for (const { localRef, localSha, remoteSha } of Array.isArray(lines) ? lines : []) {
    // 标签由发版工作流守；删分支没有新代码可查。
    if (localRef.startsWith('refs/tags/')) continue
    if (ZERO.test(localSha)) continue
    if (!ZERO.test(remoteSha)) {
      ranges.push({ from: remoteSha, to: localSha })
      continue
    }
    // 新分支：和 origin/main 的分叉点比；找不到分叉点就保守全跑。
    const base = git(['merge-base', localSha, 'origin/main'])
    if (typeof base !== 'string' || base === '') {
      incomplete = true
      continue
    }
    ranges.push({ from: base, to: localSha })
  }
  return { ranges, incomplete }
}

export const changedPathsFor = (ranges, git) => {
  if (ranges?.incomplete === true) return null
  const paths = new Set()
  for (const { from, to } of ranges?.ranges ?? []) {
    const out = git(['diff', '--name-only', from, to])
    if (typeof out !== 'string') return null
    for (const line of out.split('\n')) {
      const name = line.trim()
      if (name !== '') paths.add(name)
    }
  }
  return [...paths]
}

// 小改动：不超过 3 个文件、50 行增删，且没有二进制。二进制按大改动处理。
export const SMALL_CHANGE = Object.freeze({ files: 3, lines: 50 })

export const changedStatsFor = (ranges, git) => {
  if (ranges?.incomplete === true) return null
  let files = 0
  let lines = 0
  let binary = false
  for (const { from, to } of ranges?.ranges ?? []) {
    const out = git(['diff', '--numstat', from, to])
    if (typeof out !== 'string') return null
    for (const row of out.split('\n')) {
      if (row.trim() === '') continue
      const [added, removed] = row.split('\t')
      files += 1
      if (added === '-' || removed === '-') {
        binary = true
        continue
      }
      const addedCount = Number(added)
      const removedCount = Number(removed)
      if (!Number.isFinite(addedCount) || !Number.isFinite(removedCount)) {
        binary = true
        continue
      }
      lines += addedCount + removedCount
    }
  }
  return { files, lines, binary }
}

export const isSmallChange = stats => (
  stats !== null &&
  stats.files > 0 &&
  stats.files <= SMALL_CHANGE.files &&
  stats.lines <= SMALL_CHANGE.lines &&
  stats.binary !== true
)

const run = () => {
  const lines = parsePushLines(readFileSync(0, 'utf8'))
  if (lines.length === 0) return 0
  if (lines.every(line => line.localRef.startsWith('refs/tags/'))) return 0
  const git = args => {
    const result = spawnSync('git', args, { encoding: 'utf8' })
    return result.status === 0 ? String(result.stdout ?? '').trim() : null
  }
  const ranges = pushRanges(lines, git)
  const paths = changedPathsFor(ranges, git)
  const stats = changedStatsFor(ranges, git)
  const small = isSmallChange(stats)
  const env = { ...process.env, LODGE_GATE_PATHS: (paths ?? []).join('\n') }
  // 钩子继承 Git 的仓库环境；门禁里的测试要操作临时仓库，不能带着它跑。
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key]
  if (small) {
    console.log(`小改动（${stats.files} 个文件，${stats.lines} 行）：只跑 npm test`)
  }
  const result = small
    ? spawnSync('npm', ['test'], { stdio: 'inherit', env })
    : spawnSync('npm', ['run', 'check:done', '--', '--changed'], { stdio: 'inherit', env })
  return result.status ?? 1
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(run())
}
