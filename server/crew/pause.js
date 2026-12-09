// 房间的暂停/恢复只有一个形状：state、pauseReason、idle 和进度计数。
// 用户暂停、额度、监督面、成员异常、审批卡、换身体、复核放行都从这里进；各自只保留自己的事件。
import { ROOM_STATE } from '../../shared/states.js'

export const enterPause = (current, reason) => {
  if (current?.state !== ROOM_STATE.active) return false
  current.state = ROOM_STATE.paused
  current.pauseReason = reason
  current.idle = false
  return true
}

export const leavePause = current => {
  if (current?.state !== ROOM_STATE.paused) return false
  current.state = ROOM_STATE.active
  current.pauseReason = null
  current.idle = false
  // 恢复就是重新开始数：否则下一次空转检查会拿暂停前的计数立刻再停一次。
  current.noProgress = 0
  return true
}
