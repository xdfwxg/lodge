// 项目套件先跑一遍：新任务对齐前，把这些检查在当前版本上的结果交给规划师。
// 跑的是干净副本，命令的副作用不落回房间；结果只作事实，决定仍由规划师写进契约。
import { CHECK_ORIGINS, runCheck } from '../checks/runner.js'
import { workspaceOf } from '../runtime/workspace.js'

const DEFAULT_LIMIT = 8

export const runSuiteChecks = async ({
  room,
  suite = [],
  limit = DEFAULT_LIMIT,
  provider = null,
  run = runCheck,
}) => {
  const checks = (Array.isArray(suite) ? suite : [])
    .filter(item => typeof item?.command === 'string' && item.command.trim() !== '')
    .slice(0, limit)
  if (checks.length === 0) return []
  const source = typeof room?.sourceRepo === 'string' && room.sourceRepo !== '' ? room.sourceRepo : room?.repoPath
  const workspace = provider ?? workspaceOf(room)
  if (typeof source !== 'string' || source === '' || typeof workspace?.isolatedCopy !== 'function') {
    return checks.map(item => ({ statement: item.statement, command: item.command, status: 'unknown' }))
  }
  let copy = null
  try {
    copy = workspace.isolatedCopy({ source, ref: null })
    const results = []
    for (const item of checks) {
      const result = await run({ origin: CHECK_ORIGINS.probe, command: item.command, cwd: copy.path })
      results.push({
        statement: item.statement,
        command: item.command,
        ...(item.examples === undefined ? {} : { examples: item.examples }),
        status: result?.status ?? 'unknown',
        exit: Number.isInteger(result?.exit) ? result.exit : null,
      })
    }
    return results
  } catch {
    return checks.map(item => ({ statement: item.statement, command: item.command, status: 'unknown' }))
  } finally {
    if (copy !== null && typeof workspace.removeIsolatedCopy === 'function') {
      try { workspace.removeIsolatedCopy({ source, copy }) } catch {}
    }
  }
}
