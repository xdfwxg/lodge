// 缺事实的账本：发送前的门只记一条 turn.facts_missing，指标和界面从同一份事件里算。
// 这里不判缺什么、也不决定发不发；那是 plan/turn-facts.js 的表和发送方的事。
export const FACTS_MISSING_EVENT = 'turn.facts_missing'

// 一轮里缺过几次、缺在哪几种回合、最常缺哪个事实、最后一次是什么；同时给出全房间总数。
// 只读事件，不新增状态：房间、阶段、事件仍是唯一真相。
export const factsGapsOf = (events = [], { roundId = '' } = {}) => {
  const all = (Array.isArray(events) ? events : [])
    .filter(event => event?.type === FACTS_MISSING_EVENT)
  const gaps = roundId === ''
    ? all
    : all.filter(event => event?.roundId === roundId)
  const byKind = {}
  const byFact = {}
  const byOwner = {}
  for (const gap of gaps) {
    const payload = gap.payload ?? {}
    const kind = typeof payload.kind === 'string' && payload.kind !== '' ? payload.kind : 'unknown'
    byKind[kind] = (byKind[kind] ?? 0) + 1
    for (const field of Array.isArray(payload.missing) ? payload.missing : []) {
      byFact[field] = (byFact[field] ?? 0) + 1
    }
    // 旧事件没有 owner：只按“谁补”统计写了的，不替它猜。
    if (typeof payload.owner === 'string' && payload.owner !== '') {
      byOwner[payload.owner] = (byOwner[payload.owner] ?? 0) + 1
    }
  }
  return {
    count: gaps.length,
    byKind,
    byFact,
    byOwner,
    last: gaps.length === 0 ? null : (gaps.at(-1)?.payload ?? null),
    // 房间视图默认看当前轮；这个总数留给“这间房总共缺过几次”。
    total: all.length,
  }
}
