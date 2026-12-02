// 「这一步现在该谁做什么」只有一份：义务。
// 一条义务只说四件事：谁、什么动作、什么时候到期、被谁认领；
// 回合是认领的一种方式，人的决定/回答/审批是没有到期时间的另一种。
// 这里不存表，也不改状态：从房间里已有的事实（交接、消息、人的待办）投影出来。
import { APPROVAL_STATE } from '../../shared/states.js'
import { DECISION_STATUS } from '../../shared/decision.js'
import { isOpenAssignment, isSubmittedAssignment, isWorkAssignment } from './assignments.js'
import { lostAssignmentOf } from './in-flight.js'

export const OBLIGATION_ACTOR = Object.freeze({
  human: 'human',
  worker: 'worker',
  verifier: 'verifier',
  planner: 'planner',
  platform: 'platform',
})

export const OBLIGATION_ACTION = Object.freeze({
  decide: 'decide',
  answer: 'answer',
  approve: 'approve',
  execute: 'execute',
  review: 'review',
  route: 'route',
  start: 'start',
})

const stageOf = assignment => (
  Number.isInteger(assignment?.stageIndex) ? assignment.stageIndex : assignment?.stage
)
const latest = list => [...list]
  .sort((a, b) => (Number(a?.updatedAt ?? a?.createdAt ?? 0) - Number(b?.updatedAt ?? b?.createdAt ?? 0)))
  .at(-1) ?? null
const timeOf = item => Number(item?.submittedAt ?? item?.updatedAt ?? item?.sentAt ?? item?.createdAt ?? 0)

const obligation = ({ actor, action, because, since, dueAt = null, memberId = null }) => ({
  actor,
  action,
  because,
  since: Number(since) || 0,
  dueAt: Number.isFinite(dueAt) ? dueAt : null,
  memberId: typeof memberId === 'string' && memberId !== '' ? memberId : null,
})

// 人在等的时候没有到期时间：人不算卡住。
const humanObligations = (room, sinceProgress) => {
  const list = []
  if (room?.pendingDecision?.status === DECISION_STATUS.open) {
    list.push(obligation({
      actor: OBLIGATION_ACTOR.human,
      action: OBLIGATION_ACTION.decide,
      because: 'human-decision',
      since: Number(room.pendingDecision.at ?? sinceProgress),
    }))
  }
  if (typeof room?.openQuestion === 'string' && room.openQuestion.trim() !== '') {
    list.push(obligation({
      actor: OBLIGATION_ACTOR.human,
      action: OBLIGATION_ACTION.answer,
      because: 'human-question',
      since: sinceProgress,
    }))
  }
  if ((room?.approvals ?? []).some(item => item?.state === APPROVAL_STATE.pending)) {
    list.push(obligation({
      actor: OBLIGATION_ACTOR.human,
      action: OBLIGATION_ACTION.approve,
      because: 'human-approval',
      since: sinceProgress,
    }))
  }
  return list
}

// 执行与复核的义务来自交接事实；到期只由这里算，读的人不再各判一次。
const workObligations = ({ room, assignments, messages, now, idleMs, reviewStartMs, stageIndex, sinceProgress }) => {
  const list = []
  const inStage = assignments.filter(item => stageOf(item) === stageIndex)
  const work = inStage.filter(isWorkAssignment)
  const openWork = work.filter(isOpenAssignment)
  const openReview = inStage.filter(item => item?.reason === 'review' && isOpenAssignment(item))
  const reported = latest(work.filter(isSubmittedAssignment))

  // 丢交给不只发生在执行派工上：问规划师的那一拍同样会没人接。
  // 复核交接由复核会话自己收口，lostAssignmentOf 会跳过验收员。
  const lost = lostAssignmentOf({
    ...room,
    assignments: inStage.filter(item => isOpenAssignment(item) && item.reason !== 'review'),
  }, messages, now)
  if (lost !== null) {
    list.push(obligation({
      actor: OBLIGATION_ACTOR.worker,
      action: OBLIGATION_ACTION.execute,
      because: 'lost-handoff',
      memberId: lost.toMemberId,
      since: Number(lost.sentAt ?? lost.createdAt ?? sinceProgress),
      // 已经过了丢交窗口：这一条现在就是到期状态。
      dueAt: 0,
    }))
  }

  for (const item of openWork) {
    if (lost !== null && item.id === lost.id) continue
    list.push(obligation({
      actor: OBLIGATION_ACTOR.worker,
      action: OBLIGATION_ACTION.execute,
      because: 'awaiting-worker',
      memberId: item.toMemberId,
      since: timeOf(item) || sinceProgress,
      // 派出去的活在丢交窗口内不算到期；到期由上面那条 lost 义务表达。
      dueAt: null,
    }))
  }

  for (const item of openReview) {
    const since = timeOf(item) || sinceProgress
    list.push(obligation({
      actor: OBLIGATION_ACTOR.verifier,
      action: OBLIGATION_ACTION.review,
      because: 'review-requested',
      memberId: item.toMemberId,
      since,
      dueAt: since + reviewStartMs,
    }))
  }

  if (reported !== null) {
    const reportAt = timeOf(reported) || sinceProgress
    const verdictAfter = messages.some(message => (
      message?.kind === 'verdict' &&
      (message.meta?.stage ?? 0) === stageIndex &&
      Number(message.ts ?? 0) >= reportAt
    ))
    list.push(obligation({
      actor: verdictAfter ? OBLIGATION_ACTOR.planner : OBLIGATION_ACTOR.verifier,
      action: verdictAfter ? OBLIGATION_ACTION.route : OBLIGATION_ACTION.review,
      because: verdictAfter ? 'review-finished' : 'review-pending',
      since: reportAt,
      dueAt: verdictAfter ? null : reportAt + reviewStartMs,
    }))
  }

  if (list.length === 0) {
    list.push(obligation({
      actor: OBLIGATION_ACTOR.platform,
      action: OBLIGATION_ACTION.start,
      because: 'stage-starting',
      since: sinceProgress,
      dueAt: sinceProgress + idleMs,
    }))
  }
  return list
}

export const obligationsOf = ({
  room,
  assignments,
  messages = [],
  now = Date.now(),
  idleMs = 120_000,
  reviewStartMs,
  stageIndex,
  sinceProgress,
}) => [
  ...humanObligations(room, sinceProgress),
  ...workObligations({ room, assignments, messages, now, idleMs, reviewStartMs, stageIndex, sinceProgress }),
]

// 认领只认回合：正在跑的回合、基座报的忙碌成员。
export const claimsOf = room => {
  const memberOf = item => (typeof item === 'string' ? item : item?.memberId ?? item?.id ?? null)
  const running = (room?.turnQueue ?? []).filter(item => item?.state === 'running')
  const busy = (room?.busyMembers ?? []).map(memberOf).filter(id => typeof id === 'string')
  if (running.length > 0 || busy.length > 0) {
    return { memberId: memberOf(running[0]) ?? busy[0] ?? null, kind: 'turn' }
  }
  return null
}
