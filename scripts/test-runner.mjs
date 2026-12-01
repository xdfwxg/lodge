// 测试进程里用本地执行代替基座；生产由组合根把端口指向基座的受限执行。
// 这个文件只在 `node --test` 的 --import 里加载，不进产品路径。
import { exec } from 'node:child_process'
import { promisify } from 'node:util'
import { setCommandRunner } from '../server/crew/command-runner.js'
import { setGitRunner } from '../server/crew/workspace/git.js'
import { localGitRunner } from './test-git-runner.mjs'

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
// 根声明规则与基座一致（见 test-git-runner.mjs）。
setGitRunner(localGitRunner)
