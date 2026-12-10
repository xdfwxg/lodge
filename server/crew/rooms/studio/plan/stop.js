import { evidenceView } from '../../../evidence.js'
// 工作室这一步下一步该谁做：先人的决定，再这一步的证据，最后复核。
// 「停没停」的总规则在 crew/stop.js；这里只回答“工作室的阶段此刻缺什么”。
import { memberDisplayName } from '../../../members/labels.js'
import { dispatchFrom, stalledAtOf, timedOutAtOf } from '../../../assignment-projections.js'
import { closeReasonOf } from '../../../assignments.js'
import { blockedSignalOf } from '../../../blocked.js'
import { latestReviewTimeout, reviewState, reworkFloor, verifierIds } from '../acceptance/verifiers.js'
import { WORK_PHASE, workStateOf } from '../../../work-state.js'
import { DECISION_STATUS } from '../../../../../shared/decision.js'
import { PLANNER_DECISION_KIND, REVIEW_STATE, STAGE_STATE } from '../../../../../shared/states.js'

const latestForStage = (messages, kind, stage, after = -1) => [...messages]
  .reverse()
  .find(message => (
    message.kind === kind &&
    (message.meta?.stage ?? 0) === stage &&
    (message.seq ?? 0) > after
  ))

export const studioStop = (room, messages = []) => {
  // 交接列表是“有没有活”的输入。缺字段不等于没有交接：以前用 `?? []` 静默兜底，
  // 换一个调用方（自动返工、CLI、评测）就会得到一张看起来正常、实际错的停因卡。
  if (!Array.isArray(room?.assignments)) {
    throw new Error('工作室的停因需要 room.assignments：用 presentRoom 造房间，或由对账器合并好交接再问')
  }
  const index = (Array.isArray(room.stages) ? room.stages : []).findIndex(stage => stage.state === STAGE_STATE.active)
  if (index < 0) return null
  const stage = room.stages[index]
  const floor = reworkFloor(messages, index)
  // 「谁在动、这一步卡没卡」只问投影；这里只把投影翻译成这一步缺什么、人能做什么。
  const work = workStateOf({ room, assignments: room.assignments, messages })
  // 有人真的在跑，或者有一件派出去的活还没到该判卡的时候：这一步轮不到人来决定。
  // review-finished 不算在飞：判定已经落地、还没有人接手，正是要给人看见的「待重做」。
  // stage-starting 也不算：那是“刚开始”的宽限期，不该压掉已经落地的判定与退回。
  const inFlight = work.phase === WORK_PHASE.acting || (
    work.phase === WORK_PHASE.waiting &&
    ['awaiting-worker', 'review-requested', 'review-pending'].includes(work.because)
  )

  if (room.pendingDecision?.status === DECISION_STATUS.open) {
    const pending = room.pendingDecision
    // 可逆的卡在等到期前不是硬停：时间到了平台按推荐项继续，人仍可以随时改。
    const defaulting = pending.reversible === true &&
      Number.isFinite(pending.defaultAt) &&
      pending.defaultAt > Date.now()
    return {
      kind: 'decision',
      stage: Number.isInteger(pending.stage) ? pending.stage : index,
      label: pending.question,
      detail: defaulting ? '不选的话，时间到了就按推荐项继续。' : '选一条路继续。',
      decisionId: pending.id,
      ...(defaulting ? { actionable: false } : {}),
    }
  }
  if (typeof room.openQuestion === 'string' && room.openQuestion.trim() !== '') {
    return { kind: 'question', stage: index, label: room.openQuestion.trim(), detail: '在下面回复后继续。' }
  }
  // 复核已经结束（超时或没给出有效结论）时，先让人看见它——哪怕成员的忙碌标记还没刷新掉。
  const timeout = latestReviewTimeout(messages, index)
  const plannerHandoff = room.lastPlannerDecision?.stage === index &&
    room.lastPlannerDecision?.kind === PLANNER_DECISION_KIND.human
  if (!plannerHandoff && stage.spine !== true && timeout !== undefined) {
    const lastVerdict = latestForStage(messages, 'verdict', index, floor)
    const lastRework = latestForStage(messages, 'rework', index)
    if (
      (timeout.ts ?? 0) > (room.reviewRetriedAt ?? 0) &&
      (timeout.ts ?? 0) > (lastVerdict?.ts ?? 0) &&
      (timeout.ts ?? 0) > (lastRework?.ts ?? 0)
    ) {
      // 平台先把能自己做的做完了（基座会停在挂住的回合，复核失败会自动重发一次）；
      // 到这里说明它已经试过，用户只该看到一个能做的决定，不该看到内部名词。
      return {
        kind: 'review-timeout',
        stage: index,
        label: '我没能把这步验收完',
        detail: '已经自动重试过一次；再试一次，或者交给你看看。',
      }
    }
  }
  // 有人真的在跑时，这一步没有轮到人来决定。
  if (work.acting !== null) return null
  // 平台已经给这一步落了一个停因（交付 blocker、越界、副本问题）：它比“验收通过等签收”
  // 更具体，也比一张没有动作的卡更早；先让人看到这一句。
  if (room.blocked?.stage === index && ['delivery', 'boundary', 'proof-supplement', 'facts'].includes(room.blocked?.reason)) {
    const signal = blockedSignalOf(room)
    if (signal !== null) return signal
  }
  // 规划师把这一步交给人以后，下一步是人拍板，不再显示“待重做”。
  const handoff = room.lastPlannerDecision
  if (handoff?.stage === index && handoff?.kind === PLANNER_DECISION_KIND.human) {
    const latestVerdict = latestForStage(messages, 'verdict', index, floor)
    if (latestVerdict !== undefined && (latestVerdict.id ?? latestVerdict.seq) === handoff.verdictId) {
      const judgment = handoff.judgment ?? {}
      return {
        kind: 'decision',
        stage: index,
        label: '规划师把这一步交给你',
        detail: judgment.actionRequired || judgment.reason || '',
      }
    }
  }
  // 目标对齐和验收与结论是脊柱阶段，系统会自己推进；它们 active 时不是人要做决定。
  if (stage.spine === true) return null
  const dispatch = dispatchFrom(room.assignments ?? [], index)
  const stalled = dispatch !== null && stalledAtOf(messages, index, dispatch.startedAt) !== null
  const timedOut = dispatch !== null && (
    timedOutAtOf(messages, index, dispatch.startedAt) !== null ||
    (room.blocked?.stage === index && room.blocked?.reason === 'timeout')
  )
  if (room.mergeConflict?.stage === index || (dispatch?.stage === index && dispatch?.conflict !== undefined && dispatch?.conflict !== null)) {
    return { kind: 'merge', stage: index, label: '合并冲突' }
  }
  if (dispatch?.stage === index && stalled) {
    const names = (dispatch.pending ?? []).map(id => memberDisplayName(room, id)).join('、')
    return {
      kind: 'parallel',
      stage: index,
      label: names === '' ? '有成员没有产出' : `${names}没有产出`,
      detail: '再试一次，或者退回重做这一步。',
    }
  }
  if (dispatch?.stage === index && timedOut) {
    const names = (dispatch.pending ?? []).map(id => memberDisplayName(room, id)).join('、')
    return {
      kind: 'parallel',
      stage: index,
      label: names === '' ? '有成员超时了' : `${names}超时了`,
      detail: '再试一次，或者退回重做这一步。',
    }
  }
  // 退回之后平台已经派了新的返工：旧那一拍“失败”是事实，但现在有人在做，不该再挂“卡住了”。
  if (inFlight) return null
  // 这一步的交接已经失败（回合被停下、没有产出）、也没有谁在跑：给一个能点的出路。
  // 只留一句“待处理”的房间等于停住了却交不回人手里。
  // 只看最近一拍：退回时旧那一拍会被记成失败，之后返工的那一拍才是“现在有没有跑完”。
  // 以前把所有失败过的交接都算进来，返工回合刚结束、平台正在催交回的那几秒里，
  // 旧那一拍的失败会被当成“这一步没跑完”——无人值守的评测就停在这张假卡上。
  const lastHandoff = (Array.isArray(room.assignments) ? room.assignments : [])
    .filter(item => item.stageIndex === index && ['dispatch', 'rework', 'retry'].includes(item.reason))
    .at(-1)
  const hasResult = evidenceView(messages).forStage(index, { after: floor }) !== undefined
  if (closeReasonOf(lastHandoff) === 'failed' && !hasResult) {
    const name = memberDisplayName(room, lastHandoff.toMemberId)
    return {
      kind: 'blocked',
      stage: index,
      label: `${name}这一步没跑完`,
      detail: '再试一次，或者交给你看看。',
    }
  }
  if (verifierIds(room).length === 0) return null
  const outcome = reviewState({ room, messages, stageIndex: index })
  // 退回之后平台自己会派返工：只要那一笔账已经落下（rework 消息），这一步就不该出现“待人”的卡。
  // 没落下才说明路由没走通——那时才让人看见“待重做”。
  if (outcome.state === 'reject') {
    if (inFlight) return null
    // 返工那一笔还没落下：这是“待重做”，交给人。
    // 落下了但返工没派出去（handoff 失败、回合没起来）：往下走，让兜底如实说它停住了。
    if (latestForStage(messages, 'rework', index) === undefined) {
      return { kind: 'rework', stage: index, label: '待重做' }
    }
  } else if (outcome.state === 'pass') {
    return { kind: 'signoff', stage: index, label: '', actionable: false }
  } else if (outcome.state === REVIEW_STATE.pending) {
    // 复核在等：不按时间判“没开始”，也不催人。回合活不活由监督面回答。
    return null
  }
  return null
}
