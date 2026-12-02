// 受控 git 的本地替身，只用于测试进程。
// 基座会拒绝声明根外的绝对路径（沙箱只让它碰声明过的目录）；这里用同一条规则，
// 调用方少声明一个根，测试就红——不等真跑房间时才在“组队”这一步失败。
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'

const under = (target, root) => target === root || target.startsWith(root.endsWith('/') ? root : `${root}/`)

// 和基座一致：工作目录、这次声明的根、系统临时目录（基座默认允许临时目录）；
// 具名设备 /dev/null 是 git 自己的写法，不当路径检查。
const outsideRoot = (args, work, roots) => {
  const allowed = [work, ...roots, tmpdir(), realpathSync(tmpdir())]
  for (const arg of args) {
    if (typeof arg !== 'string' || !arg.startsWith('/')) continue
    if (arg === '/dev/null') continue
    if (!allowed.some(root => under(arg, root))) return arg
  }
  return null
}

export const localGitRunner = ({ work, args, roots = [] }) => {
  const startedAt = Date.now()
  const outside = outsideRoot(args, work, roots)
  if (outside !== null) {
    return {
      code: 128,
      timedOut: false,
      killed: null,
      stdout: '',
      stderr: `路径指到了声明根外：${outside}`,
      durationMs: Date.now() - startedAt,
    }
  }
  try {
    const stdout = execFileSync('git', args, { cwd: work, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
    return { code: 0, timedOut: false, killed: null, stdout, stderr: '', durationMs: Date.now() - startedAt }
  } catch (error) {
    return {
      code: Number.isInteger(error?.status) ? error.status : null,
      timedOut: false,
      killed: null,
      stdout: String(error?.stdout ?? ''),
      stderr: String(error?.stderr ?? error?.message ?? ''),
      durationMs: Date.now() - startedAt,
    }
  }
}
