import { roomModeOfRoom } from './rooms/kinds.js'
import { ROOM_STATE, PAUSE_REASON } from '../../shared/states.js'

// 换身体、加成员、移除成员共用同一组时机规则，避免三条路径各写一份、各漏一项。
export const bodyChangeBlocker = (room, verb, { ignore = [] } = {}) => {
  if (room.archivedAt) return `房间已归档，先取消归档再${verb}`
  if (room.state === ROOM_STATE.stopped) return `房间已停止，继续后再${verb}`
  if (typeof room.connectionError === 'string' && room.connectionError !== '') {
    return `Lodge 服务连接中断，等连上再${verb}`
  }
  const modeBusy = roomModeOfRoom(room)?.busyNow?.(room) === true
  // 规划师自己正在跑的那一回合不算“房间在忙”：它正是在给这一版方案加成员。
  const skipped = new Set(Array.isArray(ignore) ? ignore : [])
  const busy = (room.busyMembers ?? []).filter(id => !skipped.has(id))
  const queue = (room.turnQueue ?? []).filter(item => !skipped.has(item?.memberId))
  if (busy.length > 0 || modeBusy || queue.length > 0) {
    return `房间正在做事，等手上这次做完再${verb}`
  }
  if (room.pauseReason === PAUSE_REASON.approval) return `先处理待确认的操作，再${verb}`
  return null
}
