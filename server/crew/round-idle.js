// 活着的判据：有 open 义务、有回合在跑，或者明确有人在等。三者都没有的 active 轮次就是空转。
import { ROOM_STATE, ROUND_STATUS, STAGE_STATE } from '../../shared/states.js'
// 只回答“该不该报”，不改业务结论；报出由调用方落成事实。
export const ROUND_IDLE_MS = 60_000

export const idleRoundOf = ({ room, now = Date.now(), thresholdMs = ROUND_IDLE_MS } = {}) => {
  const round = room?.workRound ?? null
  if (round === null || round.status !== ROUND_STATUS.active) return null
  if (room.state !== ROOM_STATE.active) return null
  // 人在等是合法状态：合同待批准、问题卡、决策卡、阻塞都不算空转。
  if (round.contractApproval === 'pending') return null
  if (room.openQuestion !== null && room.openQuestion !== undefined && room.openQuestion !== '') return null
  if (room.blocked !== null && room.blocked !== undefined) return null
  if (room.pendingDecision?.status === 'open') return null
  const obligations = Array.isArray(round.obligations) ? round.obligations : []
  if (obligations.some(item => item?.state === 'open' || item?.state === 'assigned')) return null
  const stages = Array.isArray(round.stages) ? round.stages : []
  const stageIndex = stages.findIndex(stage => stage?.state === STAGE_STATE.active && stage?.spine !== true)
  if (stageIndex < 0) return null
  const updatedAt = Number(round.updatedAt ?? 0)
  if (updatedAt <= 0 || now - updatedAt < thresholdMs) return null
  // 同一份状态只报一次；下一次写入会刷新 updatedAt，再空转才再报。
  if (round.idleReportedAt === updatedAt) return null
  return { roundId: round.id ?? null, stageIndex, idleFor: now - updatedAt }
}
