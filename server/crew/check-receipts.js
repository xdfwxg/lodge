// 交付卡和复现包只读收据的摘要；完整输出仍留在 check.receipt 事实里。
const summaryOf = payload => ({
  id: payload.id,
  taskContentHash: payload.taskContentHash ?? null,
  deliveryId: payload.deliveryId ?? null,
  clauseIds: Array.isArray(payload.clauseIds) ? payload.clauseIds : [],
  origin: payload.origin ?? '',
  command: payload.command ?? '',
  status: payload.status ?? 'missing',
  exit: Number.isInteger(payload.exit) ? payload.exit : null,
  durationMs: Number.isInteger(payload.durationMs) ? payload.durationMs : 0,
  stdoutHash: payload.stdoutHash ?? null,
  artifactSetHash: payload.artifactSetHash ?? null,
  artifactCount: Number.isInteger(payload.artifactCount) ? payload.artifactCount : 0,
  baselineStatus: payload.baselineStatus ?? 'unknown',
  mutationStatus: payload.mutationStatus ?? 'unknown',
  at: Number.isFinite(payload.at) ? payload.at : null,
})

export const receiptSummariesOf = (events = [], { roundId = '' } = {}) => (
  (Array.isArray(events) ? events : [])
    .filter(event => (
      event?.type === 'check.receipt' &&
      event.payload !== null &&
      typeof event.payload === 'object' &&
      (roundId === '' || event.roundId === undefined || event.roundId === null || event.roundId === roundId)
    ))
    .map(event => summaryOf(event.payload))
)

// 交付卡上的“检查”一行：同一份交付的证明入口收据。多条入口按最差状态合并，
// 行为要变的步骤里，入口在改动前也绿才算 weak。
export const proofReceiptViewOf = ({ receipts = [], deliveryId = null, behavior = 'change' } = {}) => {
  if (typeof deliveryId !== 'string' || deliveryId === '') return null
  const relevant = (Array.isArray(receipts) ? receipts : [])
    .filter(receipt => receipt?.deliveryId === deliveryId && receipt.origin === 'delivered')
  if (relevant.length === 0) return null
  const entries = relevant.filter(receipt => !Array.isArray(receipt.clauseIds) || receipt.clauseIds.length === 0)
  const primary = entries[0] ?? relevant[0]
  // 入口和每个 step 都是证明的一部分；任何一步没跑绿，整份证明就不算绿。
  const statuses = relevant.map(receipt => receipt.status)
  const status = statuses.includes('failed')
    ? 'failed'
    : statuses.includes('timeout')
      ? 'timeout'
      : statuses.includes('error')
        ? 'error'
        : statuses.every(value => value === 'passed') ? 'verified' : 'missing'
  return {
    status,
    entry: primary.command ?? '',
    exit: primary.exit ?? null,
    durationMs: primary.durationMs ?? 0,
    stdoutHash: primary.stdoutHash ?? null,
    baseline: primary.baselineStatus ?? 'unknown',
    weak: behavior !== 'preserve' && entries.some(receipt => receipt.baselineStatus === 'passed'),
    receiptIds: relevant.map(receipt => receipt.id),
  }
}
