// 历史合同：这一回合引擎拿到哪段会话、哪些房间事实、完整日志在哪里。
// 会话范围只由 sessionScopeOf 定义；投影只由房间事实生成，不另存一份历史。
import { join } from 'node:path'
import { sessionContractOf } from './rooms/session-scope.js'
import { buildMemberHandoff } from './rooms/studio/delivery/member-handoff.js'
import { chatBriefOf } from './rooms/chat/brief.js'
import { memberDisplayName } from './members/labels.js'
import { humanLabelOf } from './human-name.js'
import { recentAndOlder } from './prompt-context.js'
import { roomDir } from './paths.js'

// 聊天室没有有效轮次时按第 1 轮处理；和调度器读同一份，不从 0 开始。
const chatRoundOf = room => (
  Number.isInteger(room?.chat?.round) && room.chat.round > 0 ? room.chat.round : 1
)

const chatRecentOf = (room, messages) => {
  const nameOf = message => message.authorId === 'you'
    ? humanLabelOf('你')
    : message.authorId === 'system' ? '房间' : memberDisplayName(room, message.authorId)
  return recentAndOlder(
    messages.filter(message => message.kind === 'chat' || message.kind === 'chat_rework'),
    { nameOf },
  )
}

// 目前只有 studio/chat 两种房间引擎；出现第三种时把 brief/recent 挂到房型钩子，
// 不在这里继续加 if。未知房型宁可给空投影，也不猜它该拿什么历史。
// brief 是房间事实的压缩投影，recent 是聊天室最近讨论的原文切片；
// transcript 是完整日志的引用，不是第二份真相。
export const historyForTurnOf = ({
  room,
  memberId = '',
  messages = [],
} = {}) => {
  const ordered = Array.isArray(messages) ? messages : []
  const last = ordered.at(-1) ?? null
  const brief = room?.roomType === 'studio'
    ? buildMemberHandoff({ room, messages: ordered, memberId })
    : room?.roomType === 'chat'
      ? chatBriefOf(ordered, { round: chatRoundOf(room) })
      : ''
  const recent = room?.roomType === 'chat' ? chatRecentOf(room, ordered) : []
  const transcriptPath = typeof room?.id === 'string' && room.id !== ''
    ? join(roomDir(room), 'transcript.jsonl')
    : ''
  return {
    ...sessionContractOf(room),
    transcript: {
      path: transcriptPath,
      messageCount: ordered.length,
      lastId: typeof last?.id === 'string' ? last.id : '',
      lastSeq: Number.isInteger(last?.seq) ? last.seq : null,
    },
    brief,
    recent,
  }
}
