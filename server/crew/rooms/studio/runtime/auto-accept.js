import { ROOM_STATE } from '../../../../../shared/states.js'

// 只有工作阶段的收尾能自动确认；开工的对齐阶段仍由建房/规划流程决定。
export const autoAcceptStageOf = room => {
  if (room?.roomType !== 'studio' || room.state !== ROOM_STATE.active || room.demo === true) return null
  // 房间已经落了停因就不是在等签收；哪怕拿到的是一份还没更新的旧快照，也不再自动确认。
  if (room.blocked !== null && room.blocked !== undefined) return null
  const need = room.needsYou
  if (need === null || need === undefined || need.kind !== 'signoff') return null
  return Number.isInteger(need.stage) ? need.stage : null
}

// 业务规则只回答“该不该确认”；确认动作由调用方注入。
// 状态一到就确认：只让出一个微任务离开当前的 emit 栈，不按时间等投影。
export const createStudioAutoAcceptor = ({
  accept,
  onError = null,
}) => {
  const pending = new Set()

  const acceptRoom = room => {
    const stage = autoAcceptStageOf(room)
    if (stage === null) return false
    const key = `${room.id}:${stage}`
    if (pending.has(key)) return false
    pending.add(key)
    Promise.resolve()
      .then(() => {
        pending.delete(key)
        return accept(room, stage)
      })
      .catch(error => onError?.(room, stage, error))
    return true
  }

  return { accept: acceptRoom }
}
