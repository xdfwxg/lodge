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

// 证据里只留判定要用的摘要：状态、命令入口、失败输出一条；完整执行事实在收据里。
export const proofSummaryOf = proof => {
  if (proof === null || proof === undefined) return null
  const entries = (Array.isArray(proof.entries) ? proof.entries : []).map(entry => ({
    entry: entry?.entry ?? '',
    status: entry?.status ?? 'unknown',
    baseline: entry?.baseline ?? 'unknown',
    exit: Number.isInteger(entry?.exit) ? entry.exit : null,
  }))
  return {
    status: proof.status ?? 'unknown',
    explicit: true,
    kind: proof.kind ?? '',
    summary: proof.summary ?? '',
    unsupported: Array.isArray(proof.unsupported) ? proof.unsupported : [],
    weak: proof.weak === true,
    error: proof.error ?? '',
    exit: Number.isInteger(proof.exit) ? proof.exit : null,
    entries,
    // 检查是证明的投影：复核、未覆盖对账都从这一份派生，不再另存一份 checks。
    ...(Array.isArray(proof.outcomeChecks) && proof.outcomeChecks.length > 0
      ? { outcomeChecks: proof.outcomeChecks.map(item => ({ outcomeId: item.outcomeId, command: item.command })) }
      : {}),
    failedOutput: proof.entries?.find?.(entry => entry?.status !== 'verified')?.output ?? proof.error ?? '',
  }
}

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
    ...(proof.status === 'unsupported'
      ? [{
        clauseIds: [],
        origin: 'delivered',
        kind: proof.kind,
        phase,
        command: proof.entry ?? '',
        status: 'unsupported',
        exit: null,
        durationMs: 0,
        stdoutHash: null,
        output: proof.error ?? proof.summary ?? '',
        baseline: 'unknown',
        mutation: 'unknown',
      }]
      : []),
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
