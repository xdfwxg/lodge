import { DECISION_STATUS } from '../../../../../shared/decision.js'
import { ROOM_STATE, STAGE_STATE } from '../../../../../shared/states.js'

// 队列里的动作到点执行前再核对一次房间：停轮、重开、退回、决策卡都会让旧动作过期。
// 过期的动作直接丢弃（不是失败重试）；房间在等人时推迟，等人回答后再来。
// 真房：规划师刚开了决策卡，队列里上一拍的返工还到点执行，把执行官派出去；房间停在“对齐中”没人收口。
export const workGateOf = ({ room, event } = {}) => {
  if (room === null || room === undefined) return { drop: 'no-room' }
  const round = room.workRound ?? null
  if (round === null || round.status !== 'active') return { drop: 'round-closed' }
  if (typeof event?.roundId === 'string' && event.roundId !== '' && round.id !== event.roundId) {
    return { drop: 'round-changed' }
  }
  const stageIndex = event?.payload?.stageIndex
  const stage = Number.isInteger(stageIndex) ? room.stages?.[stageIndex] : undefined
  if (stage === undefined || stage.kind !== 'deliverable') return { drop: 'no-stage' }
  if (stage.state !== STAGE_STATE.active) return { drop: 'stage-not-active' }
  // 房间在等人拍板：动作用不丢，但必须等回答之后再跑，不能跟人抢。
  if (room.pendingDecision?.status === DECISION_STATUS.open) return { defer: 'waiting-decision' }
  if (typeof room.openQuestion === 'string' && room.openQuestion.trim() !== '') return { defer: 'waiting-question' }
  if (room.state !== ROOM_STATE.active) return { defer: 'room-paused' }
  return null
}
