// 「这一步现在该谁做什么」只有一份：义务。
// 一条义务只说三件事：谁、什么动作、从什么时候开始；没有到期时间。
// 回合是认领的一种方式，人的决定/回答/审批是另一种。
// 这里不存表，也不改状态：从房间里已有的事实（交接、消息、人的待办）投影出来。
// 存活与超时归监督面：义务过期不是“卡住”，只是这一步还欠着谁。
import { APPROVAL_STATE } from '../../shared/states.js'
import { DECISION_STATUS } from '../../shared/decision.js'
import { isOpenAssignment, isSubmittedAssignment, isWorkAssignment } from './assignments.js'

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

const obligation = ({ actor, action, because, since, memberId = null }) => ({
  actor,
  action,
  because,
  since: Number(since) || 0,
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

// 执行与复核的义务来自交接事实；这里只投影“欠着谁”，不判断有没有在动。
const workObligations = ({ assignments, messages, stageIndex, sinceProgress }) => {
  const list = []
  const inStage = assignments.filter(item => stageOf(item) === stageIndex)
  const work = inStage.filter(isWorkAssignment)
  // 问规划师的那一拍同样是一条待接的交接；它不算 work，但不能在义务里消失。
  const openWork = inStage.filter(item => isOpenAssignment(item) && item?.reason !== 'review')
  const openReview = inStage.filter(item => item?.reason === 'review' && isOpenAssignment(item))
  const reported = latest(work.filter(isSubmittedAssignment))

  for (const item of openWork) {
    list.push(obligation({
      actor: OBLIGATION_ACTOR.worker,
      action: OBLIGATION_ACTION.execute,
      because: 'awaiting-worker',
      memberId: item.toMemberId,
      since: timeOf(item) || sinceProgress,
    }))
  }

  for (const item of openReview) {
    list.push(obligation({
      actor: OBLIGATION_ACTOR.verifier,
      action: OBLIGATION_ACTION.review,
      because: 'review-requested',
      memberId: item.toMemberId,
      since: timeOf(item) || sinceProgress,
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
    }))
  }

  if (list.length === 0) {
    list.push(obligation({
      actor: OBLIGATION_ACTOR.platform,
      action: OBLIGATION_ACTION.start,
      because: 'stage-starting',
      since: sinceProgress,
    }))
  }
  return list
}

export const obligationsOf = ({
  room,
  assignments,
  messages = [],
  stageIndex,
  sinceProgress,
}) => [
  ...humanObligations(room, sinceProgress),
  ...workObligations({ assignments, messages, stageIndex, sinceProgress }),
]

// 认领只认回合：正在跑的回合、基座报的忙碌成员。
export const actingClaimOf = room => {
  const memberOf = item => (typeof item === 'string' ? item : item?.memberId ?? item?.id ?? null)
  const running = (room?.turnQueue ?? []).filter(item => item?.state === 'running')
  const busy = (room?.busyMembers ?? []).map(memberOf).filter(id => typeof id === 'string')
  if (running.length > 0 || busy.length > 0) {
    return { memberId: memberOf(running[0]) ?? busy[0] ?? null, kind: 'turn' }
  }
  return null
}
