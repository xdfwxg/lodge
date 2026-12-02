// 「这一步此刻在等谁、有没有人动、算不算卡住」只有一个答案。
// 输入是显式的事实：交接、消息、正在跑的回合、人的待办；不在这里读时间或环境。
// 判断的主体是一条义务：谁、什么动作、什么时候到期、被谁认领（见 obligations.js）。
import { ROOM_STATE, STAGE_STATE } from '../../shared/states.js'
import { claimsOf, obligationsOf } from './obligations.js'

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

// 到期后义务的名字会变：同一件事从“在等”变成“没在动”。
const overdueBecauseOf = because => {
  if (because === 'stage-starting') return 'no-assignment'
  if (because === 'review-requested') return 'review-not-running'
  if (because === 'review-pending') return 'review-not-started'
  return because
}

const humanReasonOf = action => {
  if (action === 'decide') return 'decision'
  if (action === 'answer') return 'question'
  return 'approval'
}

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

  // 进步来自三处事实：记下的进度、这一轮的开始、最近的工具活动。
  // 都没有时才用房间自己的创建时间——不能拿“此刻”当起点，否则一步从来没动过的房间永远不算卡住。
  const lastActivity = messages.reduce((latest, message) => (
    message?.kind === 'activity' && Number.isFinite(message.ts) ? Math.max(latest, Number(message.ts)) : latest
  ), 0)
  const lastProgress = Math.max(
    Number(room?.lastProgressAt ?? 0),
    Number(room?.workRound?.updatedAt ?? 0),
    lastActivity,
  )
  const sinceProgress = lastProgress > 0
    ? lastProgress
    : Number(room?.workRound?.createdAt ?? room?.createdAt ?? 0)

  if (room?.blocked?.stage === index) {
    return state(room, index, { phase: WORK_PHASE.blocked, because: 'blocked', since: sinceProgress })
  }
  if (room?.mergeConflict?.stage === index) {
    return state(room, index, { phase: WORK_PHASE.blocked, because: 'merge-conflict', since: sinceProgress })
  }

  const obligations = obligationsOf({
    room,
    assignments,
    messages,
    now,
    idleMs,
    reviewStartMs,
    stageIndex: index,
    sinceProgress,
  })
  const human = obligations.find(item => item.actor === 'human')
  if (human !== undefined) {
    return state(room, index, {
      phase: WORK_PHASE.waiting,
      waitingOn: { kind: 'human', reason: humanReasonOf(human.action) },
      because: human.because,
      since: human.since,
    })
  }

  // 真正在动的只有回合：排队中的派工和 reported 本身都不算。
  const claim = claimsOf(room)
  if (claim !== null) {
    return state(room, index, {
      phase: WORK_PHASE.acting,
      acting: { memberId: claim.memberId, kind: claim.kind },
      because: 'turn-running',
      since: sinceProgress,
    })
  }

  const current = obligations[0]
  if (current === undefined) return state(room, index, { because: 'no-assignment' })
  const overdue = current.dueAt !== null && now >= current.dueAt
  const because = overdue ? overdueBecauseOf(current.because) : current.because
  return state(room, index, {
    phase: overdue ? WORK_PHASE.stuck : WORK_PHASE.waiting,
    stuck: overdue,
    waitingOn: {
      kind: current.actor,
      ...(current.actor === 'worker' || current.memberId !== null ? { memberId: current.memberId ?? null } : {}),
      reason: because,
    },
    because,
    since: current.since,
  })
}
