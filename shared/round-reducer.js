// 轮次状态的唯一转移函数：只读事件，不碰 IO、时间和随机数。
import { STAGE_STATE, STAGE_TRANSITIONS } from './states.js'
// 域事件现在是 `<域>.applied`；payload 仍是字段补丁，语义 payload 随后逐域替换。
const APPLIED = /^(plan|stage|delivery|review|turn|usage|pause|round)\.applied$/
const applyPatch = (state, payload) => {
  const next = { ...state }
  // 阶段状态变化：逐阶段 from → to，不重写整份数组。
  if (Array.isArray(payload?.stages)) {
    const stages = Array.isArray(next.stages) ? [...next.stages] : []
    for (const change of payload.stages) {
      const current = stages[change?.stage]
      if (current === undefined) continue
      const from = change?.from
      const to = change?.to
      if (current.state !== from) {
        throw new Error(`阶段状态已经变了：stage ${change.stage} 现在是 ${current.state}，事件写的是 ${from}`)
      }
      if (!Object.values(STAGE_STATE).includes(to) || !(STAGE_TRANSITIONS[from] ?? []).includes(to)) {
        throw new Error(`阶段转移不合法：stage ${change.stage} ${from} → ${to}`)
      }
      stages[change.stage] = { ...current, state: to }
    }
    next.stages = stages
  }
  // 语义变化集：字段名 + 变化前后；删除用 removed 标记。
  for (const change of Array.isArray(payload?.changes) ? payload.changes : []) {
    if (typeof change?.field !== 'string') continue
    if (change.removed === true) delete next[change.field]
    else next[change.field] = change.to
  }
  // 旧事件里的通用补丁形状仍认。
  for (const [field, value] of Object.entries(payload?.fields ?? {})) next[field] = value
  for (const field of payload?.removed ?? []) delete next[field]
  return next
}

export const reduceRound = (state, event) => {
  const type = typeof event?.type === 'string' ? event.type : ''
  const payload = event?.payload ?? {}
  if (APPLIED.test(type)) return applyPatch(state, payload)
  switch (type) {
    case 'wait.opened': {
      if (typeof payload.key !== 'string' || payload.key === '') return state
      const waits = Array.isArray(state?.waits) ? state.waits : []
      return { ...state, waits: [...waits.filter(wait => wait?.key !== payload.key), payload] }
    }
    case 'wait.closed': {
      const waits = Array.isArray(state?.waits) ? state.waits : []
      const next = typeof payload.key === 'string' && payload.key !== ''
        ? waits.filter(wait => wait?.key !== payload.key)
        : waits.filter(wait => !(wait?.kind === payload.kind && (payload.stage === null || payload.stage === undefined || wait?.stage === payload.stage)))
      return { ...state, waits: next }
    }
    // 到期只改这一条等待的状态；停不停、重不重试由业务决定。
    case 'wait.overdue': {
      if (typeof payload.key !== 'string' || payload.key === '') return state
      const waits = (Array.isArray(state?.waits) ? state.waits : []).map(wait => (
        wait?.key === payload.key ? { ...wait, expiredAt: payload.at ?? wait.expiredAt } : wait
      ))
      return { ...state, waits }
    }
    // 命令层的通用补丁：每个域迁成语义事件之前，状态变化先以字段补丁进事件日志。
    // 补丁已经在命令层算好；这里只做纯应用，不读视图、不猜业务。
    // 旧日志里的通用名字仍然认，避免刚写下的补丁在重放里变成未知事件。
    case 'round.patched':
      return applyPatch(state, payload)
    // 复核会话的持久检查点：把当前这一拍的完整状态落成事实，重启后从这里恢复。
    // 复核域的语义事件（请求/判定/催问）随后再拆；先让状态不再只活在内存里。
    case 'review.synced':
      return { ...state, review: payload.review ?? null }
    default:
      return state
  }
}
