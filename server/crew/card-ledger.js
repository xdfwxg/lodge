// 卡了结的唯一账本：room.cardAnswers。回答过的、被判失效的、基座已经不在等的那张卡，
// 都从这里记一笔；界面、停止逻辑、审批桥都只读这一份，不再从消息里二次推断。
// 以前内存里还有一套（重启就丢），消息里还有一套（会一直长），三份口径各不相同。
const CARD_ANSWERS_KEEP = 200

export const cardAnswerLedgerOf = room => new Set(
  Array.isArray(room?.cardAnswers) ? room.cardAnswers : [],
)

export const markCardAnswer = (store, roomId, requestId) => {
  if (typeof requestId !== 'string' || requestId === '') return null
  return store.updateRoom(roomId, current => {
    const answers = Array.isArray(current.cardAnswers) ? current.cardAnswers : []
    if (answers.includes(requestId)) return null
    current.cardAnswers = [...answers, requestId].slice(-CARD_ANSWERS_KEEP)
    return { events: [] }
  })
}
