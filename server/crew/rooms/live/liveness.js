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

// 回合开始时刻：基座 digest 带 at 和 durationMs；没有 startedAt 时用两者相减，
// 不能把结束时刻当开始，否则进行中的旧回合会替新派工销账。
export const turnStartedAtOf = message => {
  const turn = message?.turn
  if (Number.isFinite(turn?.startedAt)) return turn.startedAt
  if (Number.isFinite(turn?.at) && Number.isFinite(turn?.durationMs)) return turn.at - turn.durationMs
  return turn?.at ?? message?.at ?? null
}
