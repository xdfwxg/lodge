// 平台跑检查只有这一条路。四个来源——交付自带的证明、契约验收检查、
// 验收员的反例、注入探针——共用同一个执行器和同一种结果；来源只是元数据，
// 不再各有一套 runner、状态和文案。
import { redactSecrets } from '../../../../../shared/secrets.js'
import { runCommand } from '../../../command-runner.js'

export const CHECK_ORIGINS = Object.freeze({
  delivered: 'delivered',
  contract: 'contract',
  verifier: 'verifier',
  probe: 'probe',
})

const OUTPUT_LIMIT = 8_000

const statusOf = ({ timedOut, code }) => {
  if (timedOut) return 'timeout'
  if (code === 0) return 'passed'
  return Number.isInteger(code) ? 'failed' : 'error'
}

const checkResult = ({ origin, command, status, exit = null, output = '', stdout = '', durationMs = 0 }) => ({
  origin,
  command,
  status,
  exit,
  output,
  // 标准输出单独留一份：契约例子的“期望输出”只和 stdout 比，不和日志、警告混在一起。
  stdout,
  durationMs,
})

// 跑红是反例；超时、执行端口出错只是“没跑成”。这个区分只有这里做一次。
export const runCheck = async ({ origin = CHECK_ORIGINS.verifier, command, cwd }) => {
  const text = typeof command === 'string' ? command : ''
  if (text.trim() === '' || typeof cwd !== 'string' || cwd === '') {
    return checkResult({ origin, command: text, status: 'missing' })
  }
  const startedAt = Date.now()
  try {
    const result = await runCommand({ cwd, command: text })
    return checkResult({
      origin,
      command: text,
      status: statusOf({ timedOut: result?.timedOut === true, code: result?.code }),
      exit: Number.isInteger(result?.code) ? result.code : null,
      output: redactSecrets(String([result?.stdout, result?.stderr].filter(Boolean).join('\n')).slice(-OUTPUT_LIMIT)),
      stdout: redactSecrets(String(result?.stdout ?? '').slice(-OUTPUT_LIMIT)),
      durationMs: Number.isInteger(result?.durationMs) ? result.durationMs : Date.now() - startedAt,
    })
  } catch (error) {
    return checkResult({
      origin,
      command: text,
      status: 'error',
      output: redactSecrets(`执行端口不可用：${String(error?.message ?? error)}`),
      durationMs: Date.now() - startedAt,
    })
  }
}
