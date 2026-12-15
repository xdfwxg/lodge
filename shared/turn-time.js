// 回合开始时刻：基座 digest 带 at 和 durationMs；没有 startedAt 时用两者相减，
// 不能把结束时刻当开始，否则进行中的旧回合会替新派工销账。
export const turnStartedAtOf = message => {
  const turn = message?.turn
  if (Number.isFinite(turn?.startedAt)) return turn.startedAt
  if (Number.isFinite(turn?.at) && Number.isFinite(turn?.durationMs)) return turn.at - turn.durationMs
  return turn?.at ?? message?.at ?? null
}
