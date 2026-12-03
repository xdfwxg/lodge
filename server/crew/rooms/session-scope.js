// 会话范围是产品给基座的不透明串：一次活一个会话，换活就换串。
// 工作室按工作回合（重开、退回会递增 epoch）；聊天室按讨论轮。
// 串变了，基座就不会再续旧会话；串没变，回合内的返工还接着上一回合的上下文。
export const sessionScopeOf = room => {
  if (room === null || typeof room !== 'object') return ''
  if (room.roomType === 'studio') {
    const id = typeof room.workRound?.id === 'string' ? room.workRound.id : ''
    if (id === '') return ''
    const epoch = Math.max(0, Math.trunc(Number(room.workRound?.sessionEpoch) || 0))
    return `studio:${id}:${epoch}`
  }
  if (room.roomType === 'chat') {
    const round = Math.max(0, Math.trunc(Number(room.chat?.round) || 0))
    return `chat:${round}`
  }
  return ''
}

// 会话何时断：工作室换工作回合或递增 epoch；聊天室换讨论轮。
export const sessionContractOf = room => ({
  scope: sessionScopeOf(room),
  resetsWhen: room?.roomType === 'studio'
    ? ['work-round', 'session-epoch']
    : room?.roomType === 'chat'
      ? ['chat-round']
      : [],
})
