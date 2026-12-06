import { GOAL_STATUS, ROUND_STATUS } from './states.js'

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
