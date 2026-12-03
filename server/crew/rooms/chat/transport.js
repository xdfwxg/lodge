import { hostAddress } from '../../members/labels.js'
import { memberOf } from '../../room-members.js'
import { createThreadPort } from '../../ports/threads.js'
import { isChatReply } from './replies.js'

// 聊天调度只认这个端口：历史、回复和空闲判断都留在端口里。
export const createChatTransport = ({ engine, store, roomId }) => {
  const thread = createThreadPort({ engine, store, roomId, isReply: isChatReply })
  const refOf = memberId => {
    const room = store.readRoom(roomId)
    return memberId === 'host'
      ? hostAddress(room)?.memberRef
      : memberOf(room, memberId)?.body?.ref
  }

  return {
    ready: thread.ready,
    messageIds: thread.messageIds,
    findReply: (memberId, before) => thread.findReply(refOf(memberId), before),
  }
}
