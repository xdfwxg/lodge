import { judgmentAnchorOf, judgmentOf, normalizeJudgment } from '../../../../../shared/judgment.js'
import { gateSubmissionOf } from '../../../../../shared/gate.js'
import { leadMemberOf } from '../../../room-members.js'
import { MAX_STAGE_REWORKS } from '../delivery/relay.js'

// 退回后规划师这一回合该做什么：还没决定就催一次，催过就交给人；有决定就按返工预算落 judgment。
// 发消息、写轮次、关交接由 runtime/planner-decision 执行。
export const decidePlannerTurn = ({
  room,
  stageIndex,
  turn,
  calls = [],
  messages = [],
  // 已经催过的键集合；催没催过由调用方查同一份集合，规则只在这里判。
  nudged = null,
} = {}) => {
  const latestVerdict = [...messages].reverse()
    .find(message => message.kind === 'verdict' && (message.meta?.stage ?? 0) === stageIndex)
  if (latestVerdict === undefined || judgmentOf(latestVerdict)?.decision !== 'reject') return { action: 'ignore' }
  const verdictIndex = messages.indexOf(latestVerdict)
  if (messages.slice(verdictIndex + 1).some(message => (
    message.kind === 'evidence' && (message.meta?.stage ?? 0) === stageIndex
  ))) return { action: 'ignore' }
  const verdictId = latestVerdict.id ?? latestVerdict.seq
  if (room.lastPlannerDecision?.verdictId === verdictId) return { action: 'ignore' }
  // 平台收到退回时已经直接把重做交给执行官了；规划师这一回合只是在说话。
  // 同一份判定已经有重做账，就不能再写第二张交接卡、派第二份工。
  const alreadyRouted = messages.some(message => (
    message.kind === 'rework' &&
    (message.meta?.stage ?? 0) === stageIndex &&
    message.meta?.verdictId === verdictId
  ))
  if (alreadyRouted) return { action: 'ignore' }

  const lead = leadMemberOf(room)?.id ?? null
  const gateJudgment = gateSubmissionOf(calls, {
    type: 'planner',
    stage: stageIndex,
    actorId: lead,
  })
  const anchor = gateJudgment === null ? judgmentAnchorOf('planner', turn.reply) : null
  const nudgeKey = `${stageIndex}:${verdictId}`

  if (gateJudgment === null && anchor === null) {
    if (nudged?.has?.(nudgeKey) === true) return { action: 'missing', verdictId, lead, nudgeKey }
    return { action: 'nudge', verdictId, lead, nudgeKey }
  }

  const submitted = gateJudgment ?? normalizeJudgment({
    type: 'planner',
    text: turn.reply,
    stage: stageIndex,
    actorId: lead,
  })
  const reworksUsed = messages.filter(message => (
    message.kind === 'rework' && (message.meta?.stage ?? 0) === stageIndex
  )).length
  const judgment = submitted.rejectTo === 'worker' && reworksUsed >= MAX_STAGE_REWORKS
    ? {
      version: 1,
      type: 'planner',
      decision: 'human',
      reason: `这一步已经重做 ${reworksUsed} 次，重做次数用完了。`,
      findings: [],
      actionRequired: '重做次数已经用完；请决定继续重做、改目标，还是由你接手。',
      stage: stageIndex,
      evidenceId: null,
      actorId: lead,
      rejectTo: 'human',
      at: Date.now(),
      source: 'policy',
    }
    : submitted
  return { action: 'decide', verdictId, lead, judgment }
}

export const missingPlannerDecision = ({ stageIndex, lead, verdictId }) => ({
  version: 1,
  type: 'planner',
  decision: 'human',
  reason: '规划师没有提交决定，房间先把这一步交给你。',
  findings: [],
  actionRequired: '规划师没有提交决定；请决定这一步是重做，还是由你接手。',
  stage: stageIndex,
  evidenceId: null,
  actorId: lead,
  rejectTo: 'human',
  at: Date.now(),
  source: 'missing',
  verdictId,
})
