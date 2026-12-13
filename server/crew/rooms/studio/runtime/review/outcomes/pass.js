import { rememberAcceptanceChecks } from '../../suite.js'
import { leadMemberOf } from '../../../../../room-members.js'
import { appendHandoffProjection } from '../../projection.js'
import { handoffText } from '../../handoff-text.js'
import { memberDisplayName } from '../../../../../members/labels.js'
import { markBlocked } from '../../blocked-write.js'
import { applyRoundEvents } from '../../../../../rounds/command.js'
import { systemNotice } from '../../../../../notices.js'
import { stepTitleOf } from '../../../../../../../shared/step-label.js'
import { INTERNAL_PROMPT_MARKER } from '../../../../../internal-prompts.js'
import { resumePausedForReviewPass } from '../settle-helpers.js'

// 通过就是进展：中间步骤、最后一步签收都由系统直接确认，不再让规划师多回一回合。
// 弱证明挡签收时先原地补一次“只验证”的收口；这是通过分支自己的子状态机。
export const runPass = ctx => {
  const { store, roomId, room, pending, facts, stepNumber, advanceStage } = ctx
  resumePausedForReviewPass(store, roomId)
  store.appendEvent(roomId, 'review.passed', {
    stage: pending.stage,
    verifier: pending.verifier,
    passed: ctx.decision.passed,
    total: ctx.round.total,
  })
  const current = store.readRoom(roomId) ?? room
  // 真正绑定了这次改动的检查沉淀到项目套件；下个任务对齐时先看到它们。
  try {
    rememberAcceptanceChecks({
      projectId: current.defaultProjectId ?? current.projectId,
      checks: pending.acceptance ?? [],
    })
  } catch {}
  const later = facts.later
  // 没有完成关：验收通过就是完成，不因为验收员“没测过”停一次等人签收。
  const autoDeliver = facts.autoDeliver
  if (typeof advanceStage === 'function') {
    const failText = autoDeliver ? '没能自动交付' : later ? '没能自动进入下一步' : '没能自动收口'
    // 中间步骤通过后，验收员把结果交给规划师；下一步派工由规划师接着做。
    const passLead = leadMemberOf(current)?.id ?? null
    const nextStage = (current.stages ?? [])
      .slice(pending.stage + 1)
      .find(stage => stage?.kind === 'deliverable')
    if (ctx.pass === true && passLead !== null && nextStage !== undefined) {
      appendHandoffProjection({
        store,
        roomId,
        room: current,
        from: pending.verifier,
        targets: [passLead],
        message: to => handoffText.passedNext({
          names: to.map(id => memberDisplayName(current, id)).join('、@'),
          stage: stepNumber,
          title: current.stages?.[pending.stage]?.title ?? '',
        }),
        meta: {
          stage: pending.stage,
          reason: 'review-passed',
          dedupeKey: `review-passed:${current.workRound?.id ?? current.activeRoundId ?? ''}:${pending.stage}:${ctx.verdictMessage.id}`,
        },
      })
    }
    const advance = () => Promise.resolve(advanceStage(roomId, pending.stage, { by: 'system', auto: autoDeliver }))
    // 弱证明挡住签收、房间里又没有人接手时，把这一步标成“停下等人”：
    // 否则验收已过的房间会安静地停在原地（真房：停 180 秒没人知道）。
    const markWeakBlocked = () => {
      markBlocked({ store, roomId, emit: ctx.emit, stage: pending.stage, reason: 'proof-weak', preserve: ['proof-weak'] })
    }
    void advance()
      .then(result => {
        if (result === null || result?.ok !== false) return result
        const blockers = Array.isArray(result.fields?.blockers) ? result.fields.blockers : []
        const weak = blockers.some(item => item?.code === 'proof-weak')
        // 这一步一个文件都没改：它本身就是一次验证，按“行为不变”收口。
        // 交付的改动必须由前面某一步的检查绑住；把验证步骤当行为变更，会要求它证明一件它没做的事。
        // 前面也没有绑住的证明时不做这个转换：整轮没有东西能证明“改了什么”，交回人去定。
        const boundEarlier = (store.readMessages(roomId) ?? []).some(message => (
          message?.kind === 'evidence' &&
          Number(message.meta?.stage ?? 0) < pending.stage &&
          message.meta?.proof?.status === 'verified' &&
          message.meta?.proof?.weak !== true
        ))
        const unchanged = weak &&
          boundEarlier &&
          Array.isArray(pending.changedFiles) &&
          pending.changedFiles.length === 0
        if (!unchanged) {
          if (weak) markWeakBlocked()
          store.appendMessage(roomId, { kind: 'system', text: `验收通过了，但${failText}：${result.error ?? '待处理'}。` })
          return result
        }
        const stageNow = store.readRoom(roomId)?.stages?.[pending.stage]
        if (stageNow?.behavior === 'preserve') {
          markWeakBlocked()
          store.appendMessage(roomId, { kind: 'system', text: `验收通过了，但${failText}：${result.error ?? '待处理'}。` })
          return result
        }
        applyRoundEvents({
          store,
          roomId,
          events: [{ type: 'stage.verification_only', payload: { stage: pending.stage } }],
        })
        store.appendMessage(roomId, {
          kind: 'system',
          text: '这一步没有改文件，按验证步骤收口；交付的改动由前面的检查绑定。',
          meta: { kind: 'verification_only', stage: pending.stage },
        })
        return advance().then(second => {
          if (second !== null && second?.ok === false) {
            markWeakBlocked()
            store.appendMessage(roomId, { kind: 'system', text: `验收通过了，但${failText}：${second.error ?? '待处理'}。` })
          }
          return second
        })
      })
      .catch(error => {
        systemNotice({ store, roomId, text: `验收通过了，但${failText}；待处理。`, error })
      })
    return true
  }
  // 没有推进端口时（旧装配或测试），退回让规划师收尾的交接。
  if (ctx.factsProblemOf('summary', '收尾')) return true
  const passLead = leadMemberOf(room)?.id
  appendHandoffProjection({
    store,
    roomId,
    room,
    from: pending.verifier,
    targets: [passLead],
    message: to => handoffText.allPassed({ names: to.map(id => memberDisplayName(room, id)).join('、@') }),
    // 收尾也是一次交接：让时间线看见验收员把结果交给规划师，别让它像凭空说话。
    meta: {
      stage: pending.stage,
      reason: 'summary',
      // 一次验收轮次一条收尾；返工后再过也要有自己的一条。
      dedupeKey: `summary:${pending.stage}:${pending.evidenceId ?? ''}:${passLead ?? ''}`,
    },
  })
  const lead = leadMemberOf(room)?.id
  if (typeof lead === 'string' && lead !== '') {
    const stage = room.stages?.[pending.stage]
    const stageTitle = stage?.title ?? ''
    // 收尾也是一次成员之间的交接：验收员把结果交给规划师。
    void ctx.handoffTrigger({
      room,
      stage,
      index: pending.stage,
      from: pending.verifier,
      to: lead,
      reason: 'summary',
      prompt: [
        `第 ${stepNumber} 步「${stepTitleOf(stageTitle)}」验收通过。`,
        '请在群里用两三句话总结这一步的结果和下一步；不要改文件，也不要再派活。',
        INTERNAL_PROMPT_MARKER,
      ].join('\n'),
      parentAssignmentId: ctx.reviewAssignment?.id ?? null,
      // 同一份证据只叫一次收尾；换了一份证据是新的一拍。没有证据 id 时宁可再叫一次，也不静默吞掉。
      beat: pending.evidenceId ? { evidence: String(pending.evidenceId) } : { fresh: true },
    }).catch(error => {
      systemNotice({ store, roomId, text: '没能叫规划师收尾；这一步仍等你确认。', error })
    })
  }
  return true
}
