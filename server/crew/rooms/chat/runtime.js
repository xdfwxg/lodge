import { chatFacade } from './facade.js'
import { createChatScheduler } from './scheduler.js'
import { addTurnUsage } from '../../../../shared/usage.js'
import { createChatTransport } from './transport.js'
import { createTurnSignals } from './signals.js'
import { isChatReply } from './replies.js'
import { deliverToMember } from '../../surface-delivery.js'
import { memberOf, chatPartyOfRef } from '../../room-members.js'
import { systemNotice } from '../../notices.js'
import { isReadOnlyResearchTool } from '../../../../shared/room-access.js'
import { CHAT_PHASE, ROOM_STATE } from '../../../../shared/states.js'
import { applyRoundEvents } from '../../rounds/command.js'

// 聊天室上下文运行时：只有随机发言、主持总结和拍板，没有阶段、验收或交付回合。
export const createChatRuntime = ({ store, engine, emit, refreshRoom, onSendTurn = null }) => {
  const sendMember = async (roomId, room, memberId, text, options = {}) => {
    const delivered = await deliverToMember({
      engine,
      store,
      roomId,
      room,
      memberId,
      text,
      intent: memberId === 'host' ? 'notice' : 'chat',
      ...options,
    })
    // 送出即预期一个回合：没有回合时监督面才能把房间停下，而不是让等待器一直挂着。
    if (typeof onSendTurn === 'function') {
      onSendTurn({
        roomId,
        memberId,
        sendId: typeof options?.sendId === 'string' ? options.sendId : '',
      })
    }
    return delivered
  }

  return {
    owns: typeId => typeId === 'chat',

    create(entry, room) {
      entry.chatSignals = createTurnSignals()
      entry.chatRun = createChatScheduler({
        store,
        transport: createChatTransport({ engine, store, roomId: entry.roomId }),
        signals: entry.chatSignals,
        sendToMember: (memberId, text, options = {}) => sendMember(entry.roomId, room, memberId, text, options),
        roomId: room.id,
        engines: async () => {
          if (typeof engine?.instances !== 'function') return []
          try {
            return await engine.instances()
          } catch {
            return []
          }
        },
        emit,
        refresh: () => refreshRoom(entry, { force: true }),
        syncChat: () => entry.chat?.sync?.() ?? Promise.resolve(),
      })
    },

    detach(entry) {
      entry.chatRun?.cancel()
    },

    busyReview: () => false,
    isRunning: entry => entry.chatRun?.isRunning() === true,
    acceptsDelta: true,

    // 聊天回合也花钱：只累计用量，不生成阶段诊断。
    // 回合结束同时是回复等待器的信号：调度器据此立刻叫下一位，不再轮询历史。
    captureTurn: (entry, message) => {
      const room = store.readRoom(entry.roomId)
      const memberId = chatPartyOfRef(room, message?.authorRef)
      if (memberId !== null) {
        if (isChatReply(message?.turn)) {
          entry.chatSignals?.offer({
            memberId,
            messageId: message?.id ?? message?.turn?.turnId ?? '',
            text: message.turn.reply,
            turnId: typeof message?.turn?.turnId === 'string' ? message.turn.turnId : '',
          })
        } else {
          // 回合结束但没有可用回复（空/被停下）：叫醒等待器按“没回应”记一次，
          // 否则它要一直等到监督面停房，而预期已经被这条回合销掉了。
          entry.chatSignals?.end(memberId)
        }
      }
      const usage = message?.turn?.usage
      if (usage === undefined || usage === null) return
      // usage 是轮次字段：必须走 updateRound，updateRoom 会拒绝，事件回调里抛错会把 SSE 打断。
      {
        const current = store.readRoom(entry.roomId)
        const next = addTurnUsage(current?.usage, usage)
        if (next !== null) {
          applyRoundEvents({ store, roomId: entry.roomId, events: [{ type: 'usage.recorded', payload: { usage: next } }] })
        }
      }
    },

    // 聊天室只放行只读轻工具；写文件、跑命令和完整执行引擎都不挂在这里。
    permissionCard: async (entry, memberId, message, chat) => {
      const room = store.readRoom(entry.roomId)
      const spec = memberOf(room, memberId)
      const allowed = message.card.action === 'read' || isReadOnlyResearchTool(message.card.tool)
      try {
        await engine.answerCard({
          sessionRef: chat.sessionRef,
          requestId: message.card.requestId,
          behavior: allowed ? 'allow' : 'deny',
        })
        if (!allowed) {
          store.appendMessage(entry.roomId, {
            kind: 'system',
            text: `聊天室只放行只读工具：${spec?.name ?? memberId ?? '成员'} 被拒绝使用 ${message.card.tool ?? message.card.action ?? '该工具'}；要执行请新建工作室。`,
          })
        }
      } catch (error) {
        systemNotice({ store, roomId: entry.roomId, text: '有一步确认没能处理；待处理。', error })
      }
    },

    // 人点“接回”或监督面叫醒：把这一轮真的有动静地接回来。
    // 只是摘掉“主持正在看”，不另开一轮；没有在跑的讨论时保持原样。
    resume: async entry => {
      const room = store.readRoom(entry.roomId)
      if (room === null || room.state !== ROOM_STATE.active) return
      if (room.chat?.hostThinking === true) {
        const updated = store.updateRoom(entry.roomId, current => {
          if (current.chat?.hostThinking !== true) return null
          current.chat = { ...current.chat, hostThinking: false }
          return { events: [] }
        })
        if (updated !== null) emit('room', updated)
      }
      if (chatFacade.runningOf(room) !== true) return
      if (entry.chatRun?.isRunning?.() === true) return
      await entry.chatRun.start(room, { resume: true })
    },

    resumeIfRunning(entry, room) {
      if (room.chat?.hostThinking === true) {
        const updated = store.updateRoom(entry.roomId, current => {
          if (current.chat?.hostThinking !== true) return null
          current.chat = { ...current.chat, hostThinking: false }
          return { events: [] }
        })
        if (updated !== null) emit('room', updated)
      }
      if (room.state === ROOM_STATE.active && chatFacade.runningOf(room)) void entry.chatRun.start(room, { resume: true })
    },

    // 聊天室也走持久队列：到点的这一轮交给运行时续跑，进程重启不丢。
    // 队列项才是“这一轮要跑”的持久事实：入队和 chat.running 是两笔写，
    // 进程可能在中间退出；此时 running 还没落库，但这一轮不能因此被丢掉。
    handleWork: async (entry, event) => {
      if (event.kind !== 'chat.round') return false
      const room = store.readRoom(entry.roomId)
      if (room === null || room.state !== ROOM_STATE.active) return true
      const round = Number(event.payload?.round)
      const current = Number(room.chat?.round) || 1
      // 旧轮次的残留项不能把已经往前走的一轮重新开起来。
      if (Number.isInteger(round) && round !== current) return true
      // 已经收尾或被叫停的一轮不再自己复活。
      if (room.chat?.phase === CHAT_PHASE.concluded || room.chat?.interrupted === true) return true
      if (room.chat?.running === true && entry.chatRun?.isRunning() === true) return true
      await entry.chatRun.start(room, { resume: true })
      return true
    },

    start(entry, room, options = {}) {
      return entry.chatRun.start(room, options)
    },

    continue(entry, room, note = '', options = {}) {
      return entry.chatRun.start(store.readRoom(room.id) ?? room, {
        note,
        speakerIds: options.speakerIds,
        resume: options.resume === true,
      })
    },

    hostIntent(entry, room, text) {
      return entry.chatRun.hostIntent(store.readRoom(room.id) ?? room, text)
    },

    muteMember(entry, room, memberId, muted) {
      if (!(room.members ?? []).some(member => member.id === memberId)) return null
      const updated = store.updateRoom(entry.roomId, current => {
        const ids = new Set(Array.isArray(current.chat?.mutedIds) ? current.chat.mutedIds : [])
        if (muted === true) ids.add(memberId)
        else ids.delete(memberId)
        current.chat = { ...current.chat, mutedIds: [...ids] }
        current.heldMembers = [...ids]
        return { events: [{ type: 'chat.mute', payload: { memberId, muted: muted === true } }] }
      })
      if (updated !== null) emit('room', updated)
      return updated
    },

    cancel(entry) {
      entry.chatRun?.cancel()
    },

    requestReview: async () => { throw new Error('聊天室没有验收回合') },
    startStage: async () => { throw new Error('聊天室没有阶段执行') },
    sendToMember: (entry, room, memberId, text, options = {}) => sendMember(entry.roomId, room, memberId, text, options),
  }
}
