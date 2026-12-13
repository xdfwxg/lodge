import { appendHandoffProjection } from '../../projection.js'
import { handoffText } from '../../handoff-text.js'
import { memberDisplayName } from '../../../../../members/labels.js'
import { MAX_STAGE_CONTRACT_RELAYS } from '../../../delivery/relay.js'
import { stopForContractBudget } from '../rework-budget.js'
import { amendAcceptancePrompt } from '../../../acceptance/amend-prompt.js'
import { systemNotice } from '../../../../../notices.js'
import { markBlocked } from '../../blocked-write.js'
import { refreshDecisionCopy } from '../settle-helpers.js'

// 验收员明确说“判不了”：不把不确定当通过，也不退给执行官重做，交给规划师补验收方式。
export const runUncertain = ctx => {
  const { store, roomId, room, pending, facts } = ctx
  if (facts.contractRelaysUsed >= MAX_STAGE_CONTRACT_RELAYS) {
    return stopForContractBudget({ store, roomId, stage: pending.stage, emit: ctx.emit })
  }
  if (facts.lead !== null) {
    if (ctx.factsProblemOf('decision', '决定')) return true
    // 规划师改验收方式时看的是这一份交付：副本先对齐到这一拍候选。
    refreshDecisionCopy({
      store,
      roomId,
      room,
      stageIndex: pending.stage,
      memberId: facts.lead,
      evidenceId: pending.evidenceId,
    })
    store.appendEvent(roomId, 'review.uncertain_routed', {
      stage: pending.stage,
      verifier: pending.verifier,
      uncertainties: facts.uncertainties,
    })
    store.appendMessage(roomId, {
      kind: 'system',
      text: '验收员有几条要求判不了；交给规划师补验收方式，不重做交付。',
    })
    appendHandoffProjection({
      store,
      roomId,
      room,
      from: pending.verifier,
      targets: [facts.lead],
      message: to => handoffText.uncertain({ names: to.map(id => memberDisplayName(room, id)).join('、@') }),
      meta: {
        stage: pending.stage,
        reason: 'decision',
        dedupeKey: `uncertain:${pending.stage}:${ctx.verdictMessage.id}:${facts.lead}`,
      },
    })
    void ctx.handoffTrigger({
      room,
      stage: room.stages?.[pending.stage],
      index: pending.stage,
      from: pending.verifier,
      to: facts.lead,
      reason: 'decision',
      prompt: amendAcceptancePrompt({
        stageIndex: pending.stage,
        stageTitle: room.stages?.[pending.stage]?.title ?? '',
        uncertainties: facts.uncertainties,
        room,
      }),
      parentAssignmentId: ctx.reviewAssignment?.id ?? null,
      beat: ctx.verdictMessage?.id ? { verdict: String(ctx.verdictMessage.id) } : { fresh: true },
    }).catch(error => {
      systemNotice({ store, roomId, text: '没能叫规划师补验收方式；稍后会自动再试。', error })
    })
    return true
  }
  // 没有规划师可以接手：先停下，不把不确定混成通过。
  store.appendMessage(roomId, {
    kind: 'system',
    text: '验收员有几条要求判不了，但房间没有规划师可以接手；先停在这里。',
  })
  markBlocked({ store, roomId, emit: ctx.emit, stage: pending.stage, reason: 'plan' })
  return true
}
