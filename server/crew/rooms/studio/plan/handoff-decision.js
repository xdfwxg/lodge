import { createHash } from 'node:crypto'

// 一次交接的身份和重投判断：同一拍只发一次，新一拍必须生成新 Assignment。
export const assignmentDigest = ({ roomId, index, from, to, reason, evidence, candidate, rework, parentAssignmentId, beat }) => (
  createHash('sha256')
    .update(JSON.stringify({
      roomId,
      index,
      from,
      to,
      reason,
      evidenceId: evidence?.id ?? '',
      candidate: candidate ?? '',
      rework,
      // 有 beat 时这一拍的身份由事实决定；parent 在重试时会变成上一次失败的
      // assignment，把它算进身份会让同一笔重做每 6 秒生成一条新交接。
      parentAssignmentId: (typeof beat === 'string' && beat !== '') ? '' : (parentAssignmentId ?? ''),
      beat,
    }))
    .digest('hex')
    .slice(0, 32)
)

// 一拍由平台从事实派生：fresh 是明确重发（新身份的 id 由 runtime 生成后传进来）；message/evidence/verdict
// 指认已有事实；attempt 是第几次重试。纯函数不生成随机身份，同样的输入要得到同样的拍。
export const beatOf = (beat, freshId = '') => {
  if (beat === null || beat === undefined) return ''
  if (beat.fresh === true) {
    if (typeof freshId !== 'string' || freshId === '') throw new Error('“新一拍”的交接要带一个 fresh id')
    return `fresh:${freshId}`
  }
  for (const kind of ['message', 'evidence', 'verdict']) {
    const value = beat[kind]
    if (typeof value === 'string' && value.trim() !== '') return `${kind}:${value.trim()}`
  }
  if (Number.isInteger(beat.attempt) && beat.attempt > 0) return `attempt:${beat.attempt}`
  throw new Error('交接的 beat 要指认一件事：fresh、message、evidence、verdict 或 attempt')
}

// 已有交接时该不该重发：live/settled 去重；只有送达失败能重开；工作失败是新一拍。
export const decideHandoffDelivery = ({ existing, phase, closeReason = null }) => {
  const live = phase === 'submitted' || (phase === 'open' && existing?.sentAt != null)
  const settled = phase === 'closed' && closeReason !== 'failed'
  if (existing !== null && existing !== undefined && (live || settled)) {
    return { action: 'dedupe', assignment: existing }
  }
  const deliveryRetry = existing !== null && existing !== undefined &&
    existing.deliveryFailedAt != null &&
    phase === 'open' &&
    existing.sentAt == null
  const created = existing === null || existing === undefined ||
    (phase === 'closed' && closeReason === 'failed' && !deliveryRetry)
  return {
    action: created ? 'create' : 'reuse',
    created,
    deliveryRetry: deliveryRetry === true,
  }
}
