import { spawnSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const VCS_WRITE = /(?:^|[;&|]+)\s*git(?:\s+[^\s;&|]+)*\s+(?:commit|push)\b/

export const isVcsWrite = command => VCS_WRITE.test(String(command ?? ''))

// 门禁要验被提交的那棵树。hook 的设置里会先 cd 到项目根，在 worktree 里提交时
// 那一步把 cwd 钉在主仓，check:done 就在干净的主仓上跑成假绿。
// payload.cwd 是这次 Bash 调用真正所在的目录，以它为准；拿不到才回落到当前目录。
export const verifyCwdOf = (payload = {}) => {
  const cwd = typeof payload?.cwd === 'string' ? payload.cwd : ''
  if (cwd === '') return process.cwd()
  try {
    return statSync(cwd).isDirectory() ? cwd : process.cwd()
  } catch {
    return process.cwd()
  }
}

const main = () => {
  let payload = {}
  try {
    payload = JSON.parse(readFileSync(0, 'utf8') || '{}')
  } catch {
    process.exit(0)
  }
  if (payload.tool_name !== 'Bash' || !isVcsWrite(payload.tool_input?.command)) process.exit(0)

  process.stderr.write('提交前验证：npm run check:done\n')
  const result = spawnSync('npm', ['run', 'check:done'], { cwd: verifyCwdOf(payload), encoding: 'utf8' })
  if (result.status === 0) {
    process.stderr.write('提交前验证通过。\n')
    return
  }
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim()
  process.stderr.write(`${output.slice(-4000)}\n提交前验证没通过；已拦下 git commit / git push。\n`)
  process.exit(2)
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) main()
