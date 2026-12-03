// 聊天里“这一位接过话了”的判定：跑完的回合、而且确实有文字，才算一条回复。
// 实时信号和历史回执共用这一条，避免一边把空回合/被停下的回合当成接话，另一边不当。
export const isChatReply = turn => (
  (turn?.stopReason === undefined || turn?.stopReason === 'completed') &&
  typeof turn?.reply === 'string' &&
  turn.reply.trim() !== ''
)
