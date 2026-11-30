// 卡了结的唯一账本：room.cardAnswers。回答过的、被判失效的、基座已经不在等的那张卡，
// 都从这里记一笔；界面、停止逻辑、审批桥都只读这一份，不再从消息里二次推断。
// 读的口径在 shared/attempt.js（房间判定也要用）；这里只负责写入。
import { answeredCardIds } from '../../shared/attempt.js'

const CARD_ANSWERS_KEEP = 200

export const cardAnswerLedgerOf = answeredCardIds

export const markCardAnswer = (store, roomId, requestId) => {
  if (typeof requestId !== 'string' || requestId === '') return null
  return store.updateRoom(roomId, current => {
    const answers = Array.isArray(current.cardAnswers) ? current.cardAnswers : []
    if (answers.includes(requestId)) return null
    current.cardAnswers = [...answers, requestId].slice(-CARD_ANSWERS_KEEP)
    return { events: [] }
  })
}
