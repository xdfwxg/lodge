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
export const decideSignoffAutoConfirm = ({ room, isLead = false, messages = [], stageIndex } = {}) => {
  if (!isLead) return false
  const floor = reworkFloor(messages, stageIndex)
  const verdict = [...messages].reverse().find(message => (
    message.kind === 'verdict' &&
    (message.meta?.stage ?? 0) === stageIndex &&
    (message.seq ?? 0) > floor
  ))
  return Boolean(
    room?.stages?.[stageIndex]?.state === STAGE_STATE.active &&
    verdict !== undefined &&
    verdictPassed(verdict) &&
    !hasLaterWorkStage(room, stageIndex)
  )
}

// 例子没对上时平台已经把「期望 / 实际」给过规划师：再问人要输出只递一次，不暂停房间。
export const decideExampleRequestion = ({ messages = [], stageIndex } = {}) => {
  const routed = messages.map((message, index) => ({ message, index }))
    .filter(item => item.message?.meta?.kind === 'example_routed' && (item.message.meta.stage ?? 0) === stageIndex)
    .at(-1)
  if (routed === undefined) return { requestion: false }
  const after = messages.slice(routed.index + 1)
  if (after.some(message => ['contract.amended', 'example_stuck', 'example_requestioned'].includes(message?.meta?.kind))) {
    return { requestion: false }
  }
  return { requestion: true }
}
