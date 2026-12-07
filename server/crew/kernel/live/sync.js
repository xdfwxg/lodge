import * as log from '../../log.js'
import { memberForRef, memberNameOf } from './projection.js'
import { roomLifecycleOfRoom } from '../../rooms/kinds.js'
import { failureCopy, isMemberFailureText, memberFailureKind } from '../../members/failure.js'
import { PAUSE_REASON, ROOM_STATE } from '../../../../shared/states.js'

const memberFailureOf = message => {
  if (message?.kind !== 'activity' || message.ok !== false) return null
  const text = String(message.text ?? '')
  return isMemberFailureText(text) ? text : null
}

// 引擎级错误（余额、鉴权、限流）不是普通命令失败；房间要停下来等人处理。
export const pauseForMemberFailure = (store, entry, message, fallbackMemberId = null) => {
  const text = memberFailureOf(message)
  if (text === null) return
  const room = store.readRoom(entry.roomId)
  if (room === null) return
  const memberId = memberForRef(room, message.authorRef)
    ?? (typeof fallbackMemberId === 'string' && fallbackMemberId !== '' ? fallbackMemberId : null)
  const kind = memberFailureKind(text)
  const updated = store.updateRoom(entry.roomId, current => {
    if (current.state !== ROOM_STATE.active) return null
    current.state = ROOM_STATE.paused
    current.pauseReason = PAUSE_REASON.member_error
    current.idle = false
    current.memberError = { memberId, kind, at: Date.now(), detail: text.slice(0, 500) }
    return { events: [{ type: 'room.member_error', payload: { memberId, kind, detail: text.slice(0, 500) } }] }
  })
  if (updated !== null) {
    roomLifecycleOfRoom(updated)?.markMemberFailure?.(store, updated, memberId)
    store.appendMessage(entry.roomId, {
      kind: 'system',
      text: failureCopy(kind, memberNameOf(room, memberId)),
    })
  }
}

// 成员私聊线程里的说话不是房间发言：同一句回答也会从群聊来一遍，投影进来就是两条一样的气泡。
// 私聊只取回合（成为证据），文字、活动和卡片仍以群聊为准。
export const createMemberSync = ({ store, engine, projector, onHeartbeat = null, onTurn = null }) => {
  const syncMember = async (entry, memberId) => {
    if (entry.syncing.has(memberId)) return
    const target = entry.members.get(memberId)
    if (target === undefined) return
    entry.syncing.add(memberId)
    try {
      const { messages } = await engine.history(target.sessionRef)
      for (const message of messages) {
        // 权限卡归实时订阅和审批桥；历史里的旧卡不能再落库，否则会留下一个永远等人的问题。
        if (message.card?.requestType === 'permission') continue
        entry.turns?.trackTool?.(message)
        if (message.kind === 'turn') {
          // 回合确实存在：先销派工预期，再采集；短回合没有心跳也不能被当成没开工。
          onTurn?.(entry, memberId, message)
          // 重放历史是开机路径：一条旧回合处理失败只能记下来，不能把整个 Lodge 带下去。
          try {
            await entry.turns?.captureTurn?.(message.turn, message.authorRef)
          } catch (error) {
            log.warn(`[lodge] 旧回合没能重放：${message.turn?.turnId ?? '?'} ${error?.message ?? error}`)
            store.appendEvent?.(entry.roomId, 'turn.replay_failed', {
              turnId: message.turn?.turnId ?? null,
              error: String(error?.message ?? error).slice(0, 300),
            })
          }
        } else if (message.kind !== 'text') {
          const stored = projector.toStored(entry.roomId, message, memberId)
          if (stored !== null) store.upsertMessage(stored)
          pauseForMemberFailure(store, entry, message, memberId)
        }
      }
    } finally {
      entry.syncing.delete(memberId)
    }
  }

  const subscribeMember = (entry, memberId, { answerPermission, refresh }) => {
    const target = entry.members.get(memberId)
    if (target === undefined) return
    target.unsubscribe = engine.subscribe({
      roomId: target.roomRef,
      sessionRef: target.sessionRef,
      // 游标和连接由引擎的单路订阅统一管；这里只需要知道“有没有续上”和“有没有缺口”。
      onGap: ({ reason, gapId = null }) => store.appendEvent?.(entry.roomId, 'base.gap', { reason }, { idempotencyKey: gapId }),
      onState: state => {
        if (state.connected && state.resumed !== true) {
          void syncMember(entry, memberId).catch(error => {
            log.warn(`member resync failed: ${entry.roomId} ${memberId} ${error?.message ?? error}`)
          })
        }
      },
      onEvent: event => {
        if (event.type === 'room') {
          refresh(entry, { force: true })
          return
        }
        if (event.type === 'heartbeat') {
          onHeartbeat?.(entry, event, memberId)
          return
        }
        // 成员线程也会推流式增量和连接错误：这些不是消息，不能按 message 读。
        if (event.type !== 'message') return
        const message = event.message
        if (message === undefined) return
        if (message?.card?.requestType === 'permission') {
          void answerPermission(entry, memberId, message)
          return
        }
        entry.turns?.trackTool?.(message)
        if (message.kind === 'turn') {
          onTurn?.(entry, memberId, message)
          // 同步路径上的回合处理失败只能记下来：它不该把一个房间的错变成整台 Lodge 的错。
          void Promise.resolve(entry.turns?.captureTurn?.(message.turn, message.authorRef)).catch(error => {
            log.warn(`[lodge] 回合没能采集：${message.turn?.turnId ?? '?'} ${error?.message ?? error}`)
            store.appendEvent?.(entry.roomId, 'turn.capture_failed', {
              turnId: message.turn?.turnId ?? null,
              error: String(error?.message ?? error),
            })
          })
          refresh(entry, { force: true })
        } else if (message.kind !== 'text') {
          const stored = projector.toStored(entry.roomId, message, memberId)
          if (stored !== null) store.upsertMessage(stored)
          pauseForMemberFailure(store, entry, message, memberId)
          refresh(entry)
        }
      },
    })
  }

  return { syncMember, subscribeMember }
}
