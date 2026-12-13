// 重做还在跑：别同时叫规划师改验收方式，两边会抢同一个回合。
export const runDeferRework = ctx => {
  const { store, roomId, pending, facts } = ctx
  store.appendMessage(roomId, {
    kind: 'system',
    text: '重做还在跑；验收的问题等它回来再补。',
  })
  store.appendEvent(roomId, 'review.gap_deferred', {
    stage: pending.stage,
    gaps: facts.gaps.map(gap => gap.clauseId ?? ''),
    conflicts: facts.conflicts.map(item => Array.isArray(item.clauseIds) ? item.clauseIds : []),
  })
  return true
}
