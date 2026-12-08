// 「这一步此刻在等谁、有没有人在动」只有一个答案。
// 输入是显式的事实：交接、消息、正在跑的回合、人的待办；不在这里读时间或环境。
// 生存判断不在这里：回合活不活由监督面按心跳回答；房间只投影义务。
import { ROOM_STATE, STAGE_STATE } from '../../shared/states.js'
import { actingClaimOf, obligationsOf } from './obligations.js'

export const WORK_PHASE = Object.freeze({
  idle: 'idle',
  acting: 'acting',
  waiting: 'waiting',
  blocked: 'blocked',
  paused: 'paused',
  closed: 'closed',
})

const state = (room, stage, extra = {}) => ({
  stage,
  phase: WORK_PHASE.idle,
  acting: null,
  waitingOn: null,
  because: 'no-active-stage',
  since: 0,
  ...extra,
})

const humanReasonOf = action => {
  if (action === 'decide') return 'decision'
  if (action === 'answer') return 'question'
  return 'approval'
}

export const workStateOf = ({
  room,
  assignments,
  messages = [],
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
  // 它只用于显示“从什么时候开始等”，不参与卡住判断。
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
  const claim = actingClaimOf(room)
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
  return state(room, index, {
    phase: WORK_PHASE.waiting,
    waitingOn: {
      kind: current.actor,
      ...(current.actor === 'worker' || current.memberId !== null ? { memberId: current.memberId ?? null } : {}),
      reason: current.because,
    },
    because: current.because,
    since: current.since,
  })
}
