import { appendHandoffProjection } from '../../projection.js'
import { handoffText } from '../../handoff-text.js'
import { memberDisplayName } from '../../../../../members/labels.js'
import { amendAcceptancePrompt } from '../../../acceptance/amend-prompt.js'
import { systemNotice } from '../../../../../notices.js'
import { refreshDecisionCopy } from '../settle-helpers.js'

// 契约自己的问题（覆盖缺口/矛盾）：交给规划师改要求，不派执行官重做。
export const runContract = ctx => {
  const { store, roomId, room, pending, facts } = ctx
  if (ctx.factsProblemOf('decision', '决定')) return true
  const lead = facts.lead
  refreshDecisionCopy({
    store,
    roomId,
    room,
    stageIndex: pending.stage,
    memberId: lead,
    evidenceId: pending.evidenceId,
  })
  store.appendEvent(roomId, 'review.contract_gap_routed', {
    stage: pending.stage,
    verifier: pending.verifier,
    gaps: facts.gaps.map(gap => gap.clauseId ?? ''),
    conflicts: facts.conflicts.map(item => Array.isArray(item.clauseIds) ? item.clauseIds : []),
  })
  store.appendMessage(roomId, {
    kind: 'system',
    text: facts.conflicts.length > 0
      ? '验收员发现两条要求互相矛盾；交给规划师改要求，不重做交付。'
      : '验收员指出有几条要求没有检查盯着；交给规划师补上，不重做交付。',
  })
  // 换人先落卡：投递失败也要让人知道这一棒交给了规划师。
  appendHandoffProjection({
    store,
    roomId,
    room,
    from: pending.verifier,
    targets: [lead],
    message: to => (facts.conflicts.length > 0
      ? handoffText.contractConflict({ names: to.map(id => memberDisplayName(room, id)).join('、@') })
      : handoffText.missingCheck({ names: to.map(id => memberDisplayName(room, id)).join('、@') })),
    meta: {
      stage: pending.stage,
      reason: 'decision',
      dedupeKey: `amend:${pending.stage}:${ctx.verdictMessage.id}:${lead}`,
    },
  })
  void ctx.handoffTrigger({
    room,
    stage: facts.stage,
    index: pending.stage,
    from: pending.verifier,
    to: lead,
    reason: 'decision',
    prompt: amendAcceptancePrompt({
      stageIndex: pending.stage,
      stageTitle: facts.stageTitle,
      gaps: facts.gaps,
      conflicts: facts.conflicts,
      ...(facts.uncertainties.length === 0 ? {} : { uncertainties: facts.uncertainties }),
      room,
    }),
    parentAssignmentId: ctx.reviewAssignment?.id ?? null,
    // 同一份证据被新的判定再次报出契约问题时，规划师要收到新的一拍；
    // 用证据去重会把第二票当成上一票的重复，房间就停在没有下一步。
    beat: ctx.verdictMessage?.id ? { verdict: String(ctx.verdictMessage.id) } : { fresh: true },
  }).catch(error => {
    systemNotice({ store, roomId, text: '没能叫规划师补上检查；稍后会自动再试。', error })
  })
  return true
}
