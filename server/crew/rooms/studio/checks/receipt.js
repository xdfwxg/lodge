// 平台检查的收据：只证明“这份任务内容上、在这个环境里跑了什么”，不替代验收判断。
// 一条收据写一次；evidence / verdict 只带 receiptId，不再各自抄一份命令结果。
import { createHash, randomUUID } from 'node:crypto'

export const CHECK_RECEIPT_VERSION = 1

const stdoutHashOf = value => `sha256:${createHash('sha256').update(String(value ?? '')).digest('hex')}`

// 沙箱 grant 是这一回合真正落下去的事实；能力报告带版本和内容哈希。
// 没有 grant 时不编造运行环境，留 null 让读的人知道缺的是哪一段。
export const checkRuntimeOf = grant => {
  if (grant === null || typeof grant !== 'object') return null
  const capabilities = grant.capabilities !== null && typeof grant.capabilities === 'object'
    ? grant.capabilities
    : {}
  return {
    backend: grant.backend ?? null,
    osBuild: grant.osBuild ?? null,
    sandbox: grant.sandbox ?? null,
    policyHash: grant.policyHash ?? null,
    capabilities: {
      checked: capabilities.checked === true,
      schema: capabilities.schema ?? null,
      version: capabilities.version ?? null,
      hash: capabilities.hash ?? null,
    },
  }
}

export const checkReceiptOf = ({
  task = null,
  deliveryId = null,
  deliveryRef = null,
  check = {},
  grant = null,
  id = null,
  at = Date.now(),
} = {}) => ({
  id: typeof id === 'string' && id !== '' ? id : `cr-${randomUUID()}`,
  schemaVersion: CHECK_RECEIPT_VERSION,
  taskContentHash: task?.taskContentHash ?? null,
  deliveryId: typeof deliveryId === 'string' && deliveryId !== '' ? deliveryId : null,
  deliveryRef: typeof deliveryRef === 'string' && deliveryRef !== '' ? deliveryRef : null,
  clauseIds: Array.isArray(check.clauseIds)
    ? check.clauseIds.filter(id => typeof id === 'string' && id !== '')
    : (typeof check.id === 'string' && check.id !== '' ? [check.id] : []),
  origin: check.origin ?? 'contract',
  ...(typeof check.kind === 'string' && check.kind !== '' ? { kind: check.kind } : {}),
  ...(typeof check.phase === 'string' && check.phase !== '' ? { phase: check.phase } : {}),
  command: typeof check.command === 'string' ? check.command : '',
  // 命令都跑在交付副本根目录；临时路径不写进事实，重跑靠 command + deliveryRef + runtime。
  cwd: '.',
  workspace: 'isolated-copy',
  status: check.status ?? 'missing',
  exit: Number.isInteger(check.exit) ? check.exit : null,
  durationMs: Number.isInteger(check.durationMs) ? check.durationMs : 0,
  stdoutHash: typeof check.stdoutHash === 'string' && check.stdoutHash !== ''
    ? check.stdoutHash
    : (typeof check.stdout === 'string' ? stdoutHashOf(check.stdout) : null),
  output: typeof check.output === 'string' ? check.output : '',
  baselineStatus: check.baseline ?? 'unknown',
  mutationStatus: check.mutation ?? 'unknown',
  vacuous: check.vacuous === true,
  runtime: checkRuntimeOf(grant),
  at,
})

export const recordCheckReceipt = ({ store, roomId, ...input } = {}) => {
  const receipt = checkReceiptOf(input)
  if (typeof store?.appendEvent === 'function') {
    store.appendEvent(roomId, 'check.receipt', receipt)
  }
  return receipt
}
