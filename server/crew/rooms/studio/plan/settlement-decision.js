import { reviewStateOf } from '../acceptance/verifiers.js'
import { hasLaterWorkStage } from '../acceptance/review-policy.js'

// 一票落下后，这一轮复核是否收口、收口后是前进还是退回。
// 写消息、关交接、推进阶段由 runtime/review/settle 执行。
export const decideSettlement = ({ round, waiting = [], room, stage } = {}) => {
  const passed = round.passed ?? 0
  const rejected = round.rejects ?? 0
  const required = round.required ?? round.total
  const state = reviewStateOf({
    total: round.total,
    required,
    passed,
    rejected,
    missing: waiting,
  })
  const reachedQuorum = state === 'pass'
  const impossible = state === 'reject'
  const settled = reachedQuorum || impossible || waiting.length === 0
  const later = hasLaterWorkStage(room, stage)
  const roundDelivers = room?.autoDeliver === true || room?.workRound?.autoDeliver === true
  return {
    passed,
    rejected,
    total: round.total,
    reachedQuorum,
    impossible,
    settled,
    later,
    autoDeliver: !later && roundDelivers,
  }
}
