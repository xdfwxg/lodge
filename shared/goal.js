import { GOAL_STATUS, ROUND_STATUS } from './states.js'

// 界面上的“当前目标”只有这一种读法：投影的 goalState 优先，其次轮次上的 goal id，最后才是旧轮/房间。
export const goalIdOf = room => {
  const candidates = [
    room?.goalState?.id,
    room?.workRound?.goalId,
    room?.workRound?.id,
    room?.id,
  ]
  for (const value of candidates) {
    if (typeof value === 'string' && value !== '') return value
  }
  return null
}

// 目标状态由它名下的轮次投影出来；服务端读模型和界面历史读同一份规则。
const OPEN = new Set([ROUND_STATUS.planning, ROUND_STATUS.active])
const BLOCKED = new Set([ROUND_STATUS.failed, ROUND_STATUS.rejected, ROUND_STATUS.stopped])

export const goalStatusOf = rounds => {
  const statuses = (Array.isArray(rounds) ? rounds : [])
    .map(round => round?.status)
    .filter(Boolean)
  if (statuses.some(status => OPEN.has(status))) return GOAL_STATUS.open
  if (statuses.includes(ROUND_STATUS.completed)) return GOAL_STATUS.done
  if (statuses.some(status => BLOCKED.has(status))) return GOAL_STATUS.blocked
  if (statuses.length === 0) return GOAL_STATUS.open
  return GOAL_STATUS.cancelled
}
