// 「这一步此刻在等谁、有没有人动、算不算卡住」只有一个答案。
// 输入是显式的事实：交接、消息、正在跑的回合、人的待办；不在这里读时间或环境。
// 交接状态只是历史的一部分——reported 本身不代表有人在动，动没动看回合和复核。
import { APPROVAL_STATE, ASSIGNMENT_STATUS, ROOM_STATE, STAGE_STATE } from '../../shared/states.js'
import { DECISION_STATUS } from '../../shared/decision.js'
import { lostAssignmentOf } from './in-flight.js'

// 结果交回到复核真正开始之间的等待上限：超过它才算“复核没有开始”。
// 这是生命周期的政策，跟着投影走；工作室的 stop/turn-utils 从这里取，避免第二份。
export const REVIEW_START_TIMEOUT = 60_000

export const WORK_PHASE = Object.freeze({
  idle: 'idle',
  acting: 'acting',
  waiting: 'waiting',
  stuck: 'stuck',
  blocked: 'blocked',
  paused: 'paused',
  closed: 'closed',
})

const OPEN = new Set([ASSIGNMENT_STATUS.created, ASSIGNMENT_STATUS.sent, ASSIGNMENT_STATUS.working])
const WORK_REASONS = new Set(['dispatch', 'rework', 'retry'])

const stageOf = assignment => (
  Number.isInteger(assignment?.stageIndex) ? assignment.stageIndex : assignment?.stage
)
const isWork = assignment => WORK_REASONS.has(assignment?.reason)
const memberOf = item => (
  typeof item === 'string' ? item : item?.memberId ?? item?.id ?? null
)
const latest = list => [...list].sort((a, b) => (Number(a?.updatedAt ?? a?.createdAt ?? 0) - Number(b?.updatedAt ?? b?.createdAt ?? 0))).at(-1) ?? null
const timeOf = item => Number(item?.updatedAt ?? item?.sentAt ?? item?.createdAt ?? 0)

const state = (room, stage, extra = {}) => ({
  stage,
  phase: WORK_PHASE.idle,
  acting: null,
  waitingOn: null,
  stuck: false,
  because: 'no-active-stage',
  since: 0,
  ...extra,
})

export const workStateOf = ({
  room,
  assignments,
  messages = [],
  now = Date.now(),
  idleMs = 120_000,
  reviewStartMs = REVIEW_START_TIMEOUT,
} = {}) => {
  if (!Array.isArray(assignments)) {
    throw new Error('工作状态需要明确的交接列表：用 presentRoom 造房间，或由对账器合并好再问')
  }
  if (room?.roomType !== undefined && room.roomType !== 'studio') {
    return state(room, null, { because: 'not-studio' })
  }
  if (room?.state !== undefined && room.state !== ROOM_STATE.active) {
    const phase = room.state === ROOM_STATE.paused ? WORK_PHASE.paused : WORK_PHASE.closed
    return state(room, null, { phase, because: `room-${room.state}` })
  }
  const stages = Array.isArray(room?.stages) ? room.stages : []
  const index = stages.findIndex(stage => stage?.state === STAGE_STATE.active)
  if (index < 0) return state(room, null)

  const lastProgress = Number(room?.lastProgressAt ?? room?.workRound?.updatedAt ?? 0)
  const sinceProgress = lastProgress > 0 ? lastProgress : now

  if (room?.blocked?.stage === index) {
    return state(room, index, { phase: WORK_PHASE.blocked, because: 'blocked', since: sinceProgress })
  }
  if (room?.mergeConflict?.stage === index) {
    return state(room, index, { phase: WORK_PHASE.blocked, because: 'merge-conflict', since: sinceProgress })
  }
  if (room?.pendingDecision?.status === DECISION_STATUS.open) {
    return state(room, index, {
      phase: WORK_PHASE.waiting,
      waitingOn: { kind: 'human', reason: 'decision' },
      because: 'human-decision',
      since: Number(room.pendingDecision.at ?? sinceProgress),
    })
  }
  if (typeof room?.openQuestion === 'string' && room.openQuestion.trim() !== '') {
    return state(room, index, {
      phase: WORK_PHASE.waiting,
      waitingOn: { kind: 'human', reason: 'question' },
      because: 'human-question',
      since: sinceProgress,
    })
  }
  if ((room?.approvals ?? []).some(item => item?.state === APPROVAL_STATE.pending)) {
    return state(room, index, {
      phase: WORK_PHASE.waiting,
      waitingOn: { kind: 'human', reason: 'approval' },
      because: 'human-approval',
      since: sinceProgress,
    })
  }

  // 真正在动的只有回合：排队中的派工、reported、复核交接本身都不算。
  const running = (room?.turnQueue ?? []).filter(item => item?.state === 'running')
  const busy = (room?.busyMembers ?? []).map(memberOf).filter(id => typeof id === 'string')
  if (running.length > 0 || busy.length > 0) {
    const memberId = memberOf(running[0]) ?? busy[0] ?? null
    return state(room, index, {
      phase: WORK_PHASE.acting,
      acting: { memberId, kind: 'turn' },
      because: 'turn-running',
      since: sinceProgress,
    })
  }

  const inStage = assignments.filter(item => stageOf(item) === index)
  const work = inStage.filter(isWork)
  const openWork = work.filter(item => OPEN.has(item?.status))
  const openReview = inStage.filter(item => item?.reason === 'review' && OPEN.has(item?.status))
  const reported = latest(work.filter(item => item?.status === ASSIGNMENT_STATUS.reported))

  if (openWork.length > 0) {
    const lost = lostAssignmentOf({ ...room, assignments: openWork }, messages, now)
    if (lost !== null) {
      return state(room, index, {
        phase: WORK_PHASE.stuck,
        stuck: true,
        waitingOn: { kind: 'worker', memberId: lost.toMemberId ?? null, reason: 'lost-handoff' },
        because: 'lost-handoff',
        since: Number(lost.sentAt ?? lost.createdAt ?? sinceProgress),
      })
    }
    const first = openWork[0]
    return state(room, index, {
      phase: WORK_PHASE.waiting,
      waitingOn: { kind: 'worker', memberId: first.toMemberId ?? null, reason: 'awaiting-worker' },
      because: 'awaiting-worker',
      since: timeOf(first) || sinceProgress,
    })
  }

  if (openReview.length > 0) {
    const first = openReview[0]
    const since = timeOf(first) || sinceProgress
    const stuck = now - since >= reviewStartMs
    return state(room, index, {
      phase: stuck ? WORK_PHASE.stuck : WORK_PHASE.waiting,
      stuck,
      waitingOn: { kind: 'verifier', memberId: first.toMemberId ?? null, reason: stuck ? 'review-not-running' : 'review-requested' },
      because: stuck ? 'review-not-running' : 'review-requested',
      since,
    })
  }

  if (reported !== null) {
    const reportAt = timeOf(reported) || sinceProgress
    const verdictAfter = messages.some(message => (
      message?.kind === 'verdict' &&
      (message.meta?.stage ?? 0) === index &&
      Number(message.ts ?? 0) >= reportAt
    ))
    if (verdictAfter) {
      return state(room, index, {
        phase: WORK_PHASE.waiting,
        waitingOn: { kind: 'planner', reason: 'review-finished' },
        because: 'review-finished',
        since: reportAt,
      })
    }
    const stuck = now - reportAt >= reviewStartMs
    return state(room, index, {
      phase: stuck ? WORK_PHASE.stuck : WORK_PHASE.waiting,
      stuck,
      waitingOn: { kind: 'verifier', reason: stuck ? 'review-not-started' : 'review-pending' },
      because: stuck ? 'review-not-started' : 'review-pending',
      since: reportAt,
    })
  }

  // 阶段还开着，没有交接也没有回合：结构上就没人管。
  const stuck = now - sinceProgress >= idleMs
  return state(room, index, {
    phase: stuck ? WORK_PHASE.stuck : WORK_PHASE.waiting,
    stuck,
    waitingOn: { kind: 'platform', reason: stuck ? 'no-assignment' : 'stage-starting' },
    because: stuck ? 'no-assignment' : 'stage-starting',
    since: sinceProgress,
  })
}
