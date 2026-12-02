import { normalizeJudgment } from '../../../../../shared/judgment.js'
import { memberDisplayName } from '../../../members/labels.js'

// 一票复核先经过这里：交的是工具还是文字、要不要催、催几次作废。
// 真正发提示、改会话状态由 runtime/review 执行。
const refusedText = (pending, name) => `${name} 交的判定被工具拒了，没有形成结论；这一轮仍未通过。`
const missingText = (pending, name) => `${name} 没有提交验收判定，这一轮仍未通过。`

export const decideVerdict = ({
  room,
  pending,
  memberId,
  gate = null,
  textAnchor = null,
  refusals = [],
  reply = '',
} = {}) => {
  const name = memberDisplayName(room, memberId)
  if (refusals.length > 0 && (textAnchor === null || textAnchor === 'pass')) {
    const refused = Number(pending.gateRefusedNudges ?? 0)
    if (refused < 2) {
      return {
        action: 'nudge-refused',
        count: refused + 1,
        refusals,
      }
    }
    return { action: 'expire', reason: 'invalid', text: refusedText(pending, name) }
  }
  if (gate === null && textAnchor === null) {
    const nudges = Number(pending.verdictNudges ?? 0)
    if (nudges < 2) {
      return { action: 'nudge-missing', count: nudges + 1 }
    }
    return { action: 'expire', reason: 'invalid', text: missingText(pending, name) }
  }
  const judgment = gate ?? normalizeJudgment({
    type: 'verdict',
    text: reply,
    stage: pending.stage,
    evidenceId: pending.evidenceId,
    actorId: pending.verifier,
  })
  return { action: 'checks', judgment }
}

export const decideVerdictCheck = ({ pending, hit }) => {
  if (hit.platformFault !== undefined) {
    return { action: 'expire', reason: 'platform', text: hit.platformFault }
  }
  const key = `${hit.flag}Attempts`
  const attempts = Number(pending[key] ?? 0) + 1
  if (attempts <= 2) {
    return { action: 'nudge', attempts, flag: hit.flag, nudge: hit.nudge }
  }
  return { action: 'expire', reason: 'invalid', text: hit.expire }
}
