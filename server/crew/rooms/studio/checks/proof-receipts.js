// 证明重跑也是平台检查：入口和每个 step 各写一张收据。
// 证明结果里的 exit / 时长 / 输出已经是平台事实；这里只归一成收据，不重新解读。
import { recordCheckReceipt } from './receipt.js'

const atOf = proof => {
  const at = Date.parse(proof?.at ?? '')
  return Number.isFinite(at) ? at : Date.now()
}

const statusOf = (status, timedOut) => (
  timedOut === true || status === 'timeout'
    ? 'timeout'
    : status === 'verified' ? 'passed'
      : status === 'failed' ? 'failed'
        : status ?? 'error'
)

export const recordProofReceipts = ({
  store,
  roomId,
  taskContentHash = null,
  deliveryId = null,
  deliveryRef = null,
  grant = null,
  proof = null,
  phase = null,
  artifacts = [],
} = {}) => {
  if (proof === null || typeof proof !== 'object') return []
  if (typeof taskContentHash !== 'string' || taskContentHash === '') return []
  const at = atOf(proof)
  const checks = [
    ...(Array.isArray(proof.entries) ? proof.entries : []).map(entry => ({
      clauseIds: [],
      origin: 'delivered',
      kind: entry.kind,
      phase,
      command: entry.entry,
      status: statusOf(entry.status, entry.timedOut),
      exit: entry.exit,
      durationMs: entry.durationMs,
      stdoutHash: entry.stdoutHash ?? null,
      output: entry.output,
      baseline: entry.baseline ?? 'unknown',
      mutation: 'unknown',
    })),
    ...(Array.isArray(proof.steps) ? proof.steps : []).map(step => ({
      clauseIds: Array.isArray(step.outcomes) ? step.outcomes : [],
      origin: 'delivered',
      kind: step.kind,
      phase,
      command: step.run,
      status: statusOf(step.status, step.timedOut),
      exit: step.exit,
      durationMs: step.durationMs,
      stdoutHash: step.stdoutHash ?? null,
      output: step.output,
      baseline: 'unknown',
      mutation: 'unknown',
    })),
  ]
  return checks.map(check => recordCheckReceipt({
    store,
    roomId,
    task: { taskContentHash },
    deliveryId,
    deliveryRef,
    grant,
    artifacts,
    at,
    check,
  }))
}
