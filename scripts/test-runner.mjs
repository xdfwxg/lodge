// 测试进程里用本地执行代替基座；生产由组合根把端口指向基座的受限执行。
// 这个文件只在 `node --test` 的 --import 里加载，不进产品路径。
import { exec, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { setCommandRunner } from '../server/crew/command-runner.js'
import { setGitRunner } from '../server/crew/workspace/git.js'

const run = promisify(exec)

setCommandRunner(async ({ cwd, command }) => {
  const startedAt = Date.now()
  try {
    const { stdout, stderr } = await run(command, { cwd, timeout: 120_000, maxBuffer: 10 * 1024 * 1024 })
    return { code: 0, timedOut: false, stdout, stderr, durationMs: Date.now() - startedAt }
  } catch (error) {
    return {
      code: Number.isInteger(error?.code) ? error.code : null,
      timedOut: error?.killed === true,
      stdout: String(error?.stdout ?? ''),
      stderr: String(error?.stderr ?? ''),
      durationMs: Date.now() - startedAt,
    }
  }
})

// 受控 git 的本地替身：测试里直接跑 git，生产由组合根指向基座。
setGitRunner(({ work, args }) => {
  const startedAt = Date.now()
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
})
