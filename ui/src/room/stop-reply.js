import { createElement as h, useState } from 'react'
import { StopIcon } from '../icons.js'
import { chatStatusOf, roomBusy } from '../../../shared/room-status.js'

// 只认真正在跑的回合（判断在 shared/room-status.js 的 roomBusy）：近两分钟的工具活动只是展示用的在场信号，
// 回合结束后不能继续留着停止键。
// 选班底那一拍还没有可停的回合（停掉的是主持人自己），不亮停止键。
export const turnRunning = room => room?.live === true && roomBusy(room) && chatStatusOf(room) !== 'selecting'

// 输入条上的刹车：只停下这次回复，不改变房间状态，也不加确认步骤。
export function StopReply({ room, label = '停止回复', icon: Icon = StopIcon, onInterrupt = null }) {
  const [busy, setBusy] = useState(false)
  if (onInterrupt === null || !turnRunning(room)) return null
  const interrupt = async () => {
    if (busy) return
    setBusy(true)
    await onInterrupt()
    setBusy(false)
  }
  return h('button', {
    type: 'button',
    className: 'crew-send',
    'aria-label': label,
    title: label,
    'data-stop': 'true',
    disabled: busy,
    onClick: () => void interrupt(),
  }, h(Icon))
}
