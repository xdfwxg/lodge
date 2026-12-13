import { appendHandoffProjection } from '../../projection.js'
import { handoffText } from '../../handoff-text.js'
import { memberDisplayName } from '../../../../../members/labels.js'
import { MAX_STAGE_CONTRACT_RELAYS } from '../../../delivery/relay.js'
import { stopForContractBudget } from '../rework-budget.js'
import { gradingStandardPrompt } from '../../../acceptance/amend-prompt.js'
import { systemNotice } from '../../../../../notices.js'
import { refreshDecisionCopy } from '../settle-helpers.js'

// 这一步改了既有测试：测试是判分标准，交给规划师确认接受新标准还是恢复原测试。
export const runStandardEdit = ctx => {
  const { store, roomId, room, pending, facts, stepNumber } = ctx
  // 这一拍决定的是测试改动本身：没有测试改动事实就不该开。
  if (ctx.factsProblemOf('grading', '决定')) return true
  if (facts.contractRelaysUsed >= MAX_STAGE_CONTRACT_RELAYS) {
    return stopForContractBudget({ store, roomId, stage: pending.stage, emit: ctx.emit })
  }
  const lead = facts.lead
  // 规划师要判的“测试改动”必须在它自己的副本里也能看到；否则它会拿旧副本否定交接。
  refreshDecisionCopy({
    store,
    roomId,
    room,
    stageIndex: pending.stage,
    memberId: lead,
    evidenceId: pending.evidenceId,
  })
  store.appendEvent(roomId, 'review.standard_edit_routed', {
    stage: pending.stage,
    verifier: pending.verifier,
    files: facts.editedTests,
    fingerprint: facts.testFingerprint,
    contractRevision: Number.isInteger(room.plan?.contract?.revision) ? room.plan.contract.revision : null,
  })
  store.appendMessage(roomId, {
    kind: 'system',
    text: '这一步改了原有的测试；测试是判分标准，交给规划师确认是接受新标准还是恢复原测试。',
  })
  appendHandoffProjection({
    store,
    roomId,
    room,
    from: pending.verifier,
    targets: [lead],
    message: to => handoffText.gradingStandard({ names: to.map(id => memberDisplayName(room, id)).join('、@') }),
    meta: {
      stage: pending.stage,
      reason: 'decision',
      dedupeKey: `standard:${pending.stage}:${facts.testFingerprint}:${lead}`,
    },
  })
  void ctx.handoffTrigger({
    room,
    stage: room.stages?.[pending.stage],
    index: pending.stage,
    from: pending.verifier,
    to: lead,
    reason: 'decision',
    prompt: gradingStandardPrompt({
      stageIndex: pending.stage,
      stageTitle: room.stages?.[pending.stage]?.title ?? '',
      files: facts.editedTests,
      diff: facts.testDiff,
      room,
    }),
    parentAssignmentId: ctx.reviewAssignment?.id ?? null,
    // 每一票是独立的一拍：同一份证据上的第二次判定不能被当成上一次的重复交接。
    beat: ctx.verdictMessage?.id ? { verdict: String(ctx.verdictMessage.id) } : { fresh: true },
  }).catch(error => {
    systemNotice({ store, roomId, text: '没能叫规划师确认测试改动；稍后会自动再试。', error })
  })
  return true
}
