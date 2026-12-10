import { reworkFloor } from '../../../../../shared/attempt.js'
import { verdictPassed } from '../../../../../shared/judgment.js'
import { OPEN_ROUND_STATUSES, STAGE_STATE } from '../../../../../shared/states.js'
import {
  amendAcceptancesOf,
  askDecisionOf,
  askQuestionOf,
  resumeRequestOf,
  rewindRequestOf,
  stopRequestOf,
  submitPlanOf,
} from '../../../../../shared/gate.js'
import { isExecutor } from '../../../room-members.js'
import { hasLaterWorkStage } from '../acceptance/review-policy.js'

// 规划师这一回合的控制动作：继续、停下、退回。控制动作先于一切，处理掉就不再派活。
export const decideControlAction = ({ leadTurn = false, calls = [], available = {} } = {}) => {
  if (!leadTurn) return { action: 'none' }
  const resume = resumeRequestOf(calls)
  if (resume !== null && available.resume === true) return { action: 'resume', request: resume }
  const stop = stopRequestOf(calls)
  if (stop !== null && available.stop === true) return { action: 'stop', request: stop }
  const rewind = rewindRequestOf(calls)
  if (rewind !== null && available.rewind === true) return { action: 'rewind', request: rewind }
  return { action: 'none' }
}

// 规划师交上来的房间动作，按优先级只认第一个：改契约、交方案、问人决定、问人事实。
export const decidePlannerIntent = ({
  role,
  isLead = false,
  roundOpen = true,
  calls = [],
  amendAvailable = false,
  planAvailable = false,
  decisionContext = {},
} = {}) => {
  if (!roundOpen) return { action: 'closed' }
  if (!isLead) return { action: 'none' }
  const amend = amendAcceptancesOf(calls)
  if ((amend.amendments.length > 0 || amend.errors.length > 0) && amendAvailable === true) {
    return { action: 'amend', amendments: amend.amendments, amendErrors: amend.errors }
  }
  const proposal = submitPlanOf(calls, { goal: decisionContext.goal ?? '' })
  if (proposal !== null && planAvailable === true) return { action: 'plan', proposal }
  const ask = askDecisionOf(calls, decisionContext)
  if (ask !== null) return { action: 'decision', ask }
  const question = askQuestionOf(calls, { at: decisionContext.at })
  if (question !== null) return { action: 'question', question }
  return { action: 'none' }
}

// 启动态只有规划师、还没有方案：先私下催一次，第二次收口给人。
export const decideBootstrap = ({ room, isLead = false, notified = false } = {}) => {
  if (!isLead) return { action: 'none' }
  const bootstrap = !(room.members ?? []).some(member => isExecutor(member))
  const waiting = (room.openQuestion !== null && room.openQuestion !== undefined && room.openQuestion !== '') ||
    room.pendingDecision?.status === 'open'
  if (!bootstrap || room.workRound?.plan != null || waiting) return { action: 'none' }
  return { action: notified ? 'settle' : 'nudge' }
}

// 目标对齐说清楚又没留问题时自动通过；这一步没有界面动作。
export const decideAlignAutoConfirm = ({ room, isLead = false, turn } = {}) => {
  const index = (room?.stages ?? []).findIndex(stage => stage.state === STAGE_STATE.active)
  const stage = room?.stages?.[index] ?? null
  return Boolean(
    isLead &&
    stage?.kind === 'decision' &&
    stage?.spine === true &&
    stage?.title === '目标对齐' &&
    OPEN_ROUND_STATUSES.has(room?.workRound?.status ?? 'active') &&
    String(turn?.reply ?? '').trim() !== '' &&
    (room.openQuestion === null || room.openQuestion === undefined || room.openQuestion === '') &&
    (room.members ?? []).some(member => isExecutor(member))
  )
}

// 验收已通过、规划师也收过尾：系统收口，不再等人点一次确认。
export const decideSignoffAutoConfirm = ({ room, isLead = false, messages = [], events = [], stageIndex } = {}) => {
  if (!isLead) return false
  const floor = reworkFloor(messages, stageIndex)
  const verdict = [...messages].reverse().find(message => (
    message.kind === 'verdict' &&
    (message.meta?.stage ?? 0) === stageIndex &&
    (message.seq ?? 0) > floor
  ))
  // 这一步改过判分标准、规划师还没用改版/返工收口：不能自动签收。
  // 否则“接受新标准还是恢复原测试”的问题会被一张旧的通过票绕过。
  const latestStandardEdit = [...events].reverse().find(event => (
    event?.type === 'review.standard_edit_routed' &&
    (event?.payload?.stage ?? 0) === stageIndex
  ))
  // 只看这一阶段的契约版本：规划师改了别的阶段，不回答这一阶段的判分标准问题。
  // 阶段没有版本号的旧房才退回整份计划的版本。
  const stageRevision = room?.stages?.[stageIndex]?.contractRevision
  const revision = Number.isInteger(stageRevision)
    ? stageRevision
    : Number(room?.plan?.contract?.revision ?? 0)
  const routedRevision = latestStandardEdit?.payload?.contractRevision
  // 老房间没有契约版本可升：等一张新的通过票（重做后）才解除，不能凭空放行。
  const advanced = Number.isInteger(routedRevision) && revision > routedRevision
  const standardEditPending = latestStandardEdit !== undefined &&
    (latestStandardEdit.at ?? 0) > (verdict?.ts ?? 0) &&
    !advanced
  return Boolean(
    room?.stages?.[stageIndex]?.state === STAGE_STATE.active &&
    verdict !== undefined &&
    verdictPassed(verdict) &&
    !hasLaterWorkStage(room, stageIndex) &&
    !standardEditPending
  )
}
