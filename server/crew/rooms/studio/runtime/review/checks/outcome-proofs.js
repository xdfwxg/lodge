import { hasLaterWorkStage } from '../../../acceptance/review-policy.js'
import { outcomeProofGaps } from '../../../acceptance/outcomes.js'
import { stepLabelAt } from '../../../../../../../shared/step-label.js'

// 收口前对一次总账：整轮目标的每条要求，所属那一步有没有跑绿的证明。
// 单步复核已经问过“这一步的证明”，这里问的是跨步骤的那一问；缺了就是平台事实，直接改判退回。
export const outcomeProofsCheck = ({ pending, judgment, room, store, roomId }) => {
  if (judgment.decision !== 'pass') return null
  if (hasLaterWorkStage(room, pending.stage)) return null
  const gaps = outcomeProofGaps({ room, messages: store.readMessages(roomId) })
  if (gaps.length === 0) return null
  const detail = gaps
    .map(gap => `${gap.stage === null ? '没有归属' : stepLabelAt(room.stages, gap.stage) || '这一步'} ${gap.id}（${gap.status}）`)
    .join('、')
  return {
    replace: {
      ...judgment,
      decision: 'reject',
      reason: `整轮目标还有要求的证明没有跑绿：${detail}；先让执行官把证明补齐，再重新复核。`,
      platformRejected: 'outcome-proofs',
    },
  }
}
