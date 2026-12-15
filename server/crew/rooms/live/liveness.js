// 从基座事件里读出的两条存活事实：这一拍是谁在跑、这个回合从什么时候开始。
// 只读事实、不判活；判活归 supervisor。
import { memberIdOfRef } from '../../room-members.js'

// 心跳归属：成员私有线程按 sessionRef 认人；群线程按这一拍正在跑的那位的 ref 认人；
// 认不出（例如聊天室主持人）才是房间级聊天心跳。规则只有这一份。
export const heartbeatOwnerOf = ({ room, event, members = null } = {}) => {
  const target = [...(members ?? new Map()).entries()]
    .find(([, item]) => item?.sessionRef === event?.sessionRef)
  if (target !== undefined) return { memberId: target[0] }
  if (room?.chatRoom?.sessionRef !== event?.sessionRef) return null
  const ref = typeof event?.memberRef === 'string' ? event.memberRef : ''
  const memberId = ref === '' ? null : memberIdOfRef(room, ref)
  if (memberId !== null) return { memberId }
  return { chat: true }
}

