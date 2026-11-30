import { evidenceView } from '../../../evidence.js'
// 工作室这一步下一步该谁做：先人的决定，再这一步的证据，最后复核。
// 「停没停」的总规则在 crew/stop.js；这里只回答“工作室的阶段此刻缺什么”。
import { memberDisplayName } from '../../../members/labels.js'
import { dispatchFrom } from '../../../assignment-projections.js'
import { lostAssignmentOf, platformBusy, recentlyActive } from '../../../in-flight.js'
import { latestReviewTimeout, reviewState, reworkFloor, verifierIds } from '../acceptance/verifiers.js'
import { REVIEW_START_TIMEOUT } from './turn-utils.js'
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

  if (room.pendingDecision?.status === DECISION_STATUS.open) {
    return {
      kind: 'decision',
      stage: Number.isInteger(room.pendingDecision.stage) ? room.pendingDecision.stage : index,
      label: room.pendingDecision.question,
      detail: '选一条路继续。',
      decisionId: room.pendingDecision.id,
    }
  }
  if (typeof room.openQuestion === 'string' && room.openQuestion.trim() !== '') {
    return { kind: 'question', stage: index, label: room.openQuestion.trim(), detail: '在下面回复后继续。' }
  }
  // 完成关：让这间房完成的那一票，这一轮没有合格的验收员，或高风险没有独立复核。
  // 平台不自动收口，把结果交给人看过再决定。
  if (room.pendingSignoff?.stage === index) {
    const independence = room.pendingSignoff.reason === 'independence'
    return {
      kind: 'decision',
      stage: index,
      label: independence ? '这一步是高风险，验收没有独立复核' : '这一步的验收没有实测记录',
      detail: '结果已经好了；按结果完成，还是退回重做？',
      pendingSignoff: true,
    }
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
  // 交接发出去两分钟，那位成员既没在忙、也没有任何动静：这不是“在做”，是丢了。
  // 不认这一条，一份停住的交接会让房间一直显示进行中（真房：晾了十五分钟才等到租约超时）。
  const lost = lostAssignmentOf(room, messages)
  if (lost !== null) {
    const name = typeof lost.toMemberId === 'string' ? memberDisplayName(room, lost.toMemberId) : ''
    return {
      kind: 'stalled',
      stage: index,
      label: '这一步停住了',
      detail: name === '' ? '派出去的活两分钟没有动静；点“继续”，我再派一次。' : `${name}那边没有接上；点“继续”，我再派一次。`,
    }
  }
  // 成员还在忙时，这一步没有轮到人来决定。
  if ((room.busyMembers ?? []).length > 0) return null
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
  if (room.mergeConflict?.stage === index || (dispatch?.stage === index && dispatch?.conflict !== undefined && dispatch?.conflict !== null)) {
    return { kind: 'merge', stage: index, label: '合并冲突' }
  }
  if (dispatch?.stage === index && dispatch?.stalled === true) {
    const names = (dispatch.pending ?? []).map(id => memberDisplayName(room, id)).join('、')
    return {
      kind: 'parallel',
      stage: index,
      label: names === '' ? '有成员没有产出' : `${names}没有产出`,
      detail: '再试一次，或者退回重做这一步。',
    }
  }
  if (dispatch?.stage === index && dispatch?.timedOut === true) {
    const names = (dispatch.pending ?? []).map(id => memberDisplayName(room, id)).join('、')
    return {
      kind: 'parallel',
      stage: index,
      label: names === '' ? '有成员超时了' : `${names}超时了`,
      detail: '再试一次，或者退回重做这一步。',
    }
  }
  // 退回之后平台已经派了新的返工：旧那一拍“失败”是事实，但现在有人在做，不该再挂“卡住了”。
  // “有没有活”只读 in-flight.js 那一份，不再在这里各写一个状态集合。
  if (platformBusy(room)) return null
  // 这一步的交接已经失败（回合被停下、没有产出）、也没有谁在跑：给一个能点的出路。
  // 只留一句“待处理”的房间等于停住了却交不回人手里。
  // 只看最近一拍：退回时旧那一拍会被记成失败，之后返工的那一拍才是“现在有没有跑完”。
  // 以前把所有失败过的交接都算进来，返工回合刚结束、平台正在催交回的那几秒里，
  // 旧那一拍的失败会被当成“这一步没跑完”——无人值守的评测就停在这张假卡上。
  const lastHandoff = (Array.isArray(room.assignments) ? room.assignments : [])
    .filter(item => item.stageIndex === index && ['dispatch', 'rework', 'retry'].includes(item.reason))
    .at(-1)
  const hasResult = evidenceView(messages).forStage(index, { after: floor }) !== undefined
  if (lastHandoff?.status === 'failed' && !hasResult) {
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
  const active = recentlyActive(room, messages, index)
  // 退回之后平台自己会派返工：只要那一笔账已经落下（rework 消息），这一步就不该出现“待人”的卡。
  // 没落下才说明路由没走通——那时才让人看见“待重做”。
  if (outcome.state === 'reject') {
    if (active) return null
    // 返工那一笔还没落下：这是“待重做”，交给人。
    // 落下了但返工没派出去（handoff 失败、回合没起来）：往下走，让兜底如实说它停住了。
    if (latestForStage(messages, 'rework', index) === undefined) {
      return { kind: 'rework', stage: index, label: '待重做' }
    }
  } else if (outcome.state === 'pass') {
    return { kind: 'signoff', stage: index, label: '', actionable: false }
  } else if (outcome.state === REVIEW_STATE.pending) {
    if (active) return null
    // 复核有没有开始，从事实推：结果已经落地，这一步还没有任何一次复核尝试。
    // 以前靠一个 reviewDue 标记（证据落地时打、复核开始时清），忘了清就让人一直等；
    // 现在不记这个标记，只读结果证据和复核交接。
    const result = [...messages].reverse().find(message => (
      message.kind === 'evidence' &&
      (message.meta?.stage ?? 0) === index &&
      (message.seq ?? 0) > floor &&
      message.meta?.kind === 'result'
    ))
    const attempted = (room.assignments ?? []).some(item => (
      item.stageIndex === index &&
      item.reason === 'review' &&
      (item.createdAt ?? 0) >= (result?.ts ?? Number.POSITIVE_INFINITY)
    ))
    // 还没超过等待上限就不算“没开始”。
    if (result !== undefined && !attempted && Date.now() - (result.ts ?? 0) < REVIEW_START_TIMEOUT) return null
    // 没有任何复核交接在外面：这不是“验收员在看”，是“复核没开始”。
    // 说成前者会让人一直等一个不会发生的结论（真房：第 3 步这样停了半小时）。
    const reviewing = (room.assignments ?? []).some(item => (
      item.stageIndex === index &&
      item.reason === 'review' &&
      ['created', 'sent', 'working'].includes(item.status)
    ))
    return reviewing
      ? { kind: 'review', stage: index, label: '验收员在看', detail: '验收员还在核对结果。', actionable: false }
      : { kind: 'review-timeout', stage: index, label: '我没能把这步验收完', detail: '再试一次，或者交给你看看。' }
  }
  // 兜底：这一步还开着，平台手上没有活，也没有别的待办——这就是停住了。
  // 以前这里返回 null，界面什么都不显示，人只能干等（真房两次半小时）。
  // 房间的不变量：要么有人在跑，要么有一件要人处理的事；第三种状态不该存在。
  // 但回合刚落地、平台还在收结果（写边界、候选、检查）的那几秒不算停住：
  // 最近的工具活动说明这一步刚有人动过，给它一个安静期。
  if (platformBusy(room)) return null
  if (active) return null
  return {
    kind: 'stalled',
    stage: index,
    label: '这一步停住了',
    detail: '点“继续”，我再派一次。',
  }
}
