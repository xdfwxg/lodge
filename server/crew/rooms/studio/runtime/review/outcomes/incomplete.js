// 没有一位验收员真的判了“不通过”：这一轮只是没凑齐（超时、判定无效）。
// 这不是把执行官的工作退回——退回会让它按一条并不存在的意见重做。
export const runIncomplete = ctx => {
  const { store, roomId, pending, round, decision } = ctx
  store.appendEvent(roomId, 'review.incomplete', {
    stage: pending.stage,
    passed: decision.passed,
    total: round.total,
    reason: round.finishReason ?? 'timeout',
  })
  return true
}
