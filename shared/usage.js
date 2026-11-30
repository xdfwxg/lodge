// 用量只记事实：能拿到的费用是 reported，拿不到就是 unknown；混合后是 partial（至少这么多）。
export const USAGE_VERSION = 1

// 每轮的花费保险丝：没有显式预算时用它。定得宽松（真实房间通常几分钱），
// 只拦跑飞的那一轮；要更多就开轮时传 budgetMicroUsd。
// 成本未知的引擎不参与这条（基座不编一个数），它们仍受时间和工具预算约束。
export const DEFAULT_ROUND_BUDGET_MICRO_USD = 5_000_000

// token 保险丝：今天的引擎都报 token，不报费用；默认 500 万输入+输出 token 一轮。
export const DEFAULT_ROUND_TOKEN_BUDGET = 5_000_000

const microOf = value => (
  typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.round(value * 1_000_000)
    : null
)

// 两种封顶只用这一份判断：钱（引擎报了费用时）和 token（所有引擎都报用量）。
// 今天的引擎只报 token、不报费用，所以默认保险丝落在 token 上；有钱的账本时两条都看。
export const usageBudgetExceeded = room => {
  const tokenBudget = Number(room?.budgetTokens)
  if (Number.isFinite(tokenBudget) && tokenBudget > 0) {
    const tokens = (Number(room?.usage?.tokens?.input) || 0) + (Number(room?.usage?.tokens?.output) || 0)
    if (tokens >= tokenBudget) return true
  }
  const budget = Number(room?.budgetMicroUsd)
  if (!Number.isFinite(budget) || budget <= 0) return false
  if (room?.usage?.costStatus === 'unknown') return false
  return (Number(room?.usage?.costMicroUsd) || 0) >= budget
}

export const addTurnUsage = (current, usage) => {
  if (usage === null || typeof usage !== 'object') return null
  const prior = current ?? null
  const cost = microOf(usage.costUsd)
  const known = cost !== null
  const priorUnknown = prior?.costStatus === 'unknown' || prior?.costStatus === 'partial'
  const priorKnown = prior !== null && ((prior?.costMicroUsd ?? 0) > 0 || prior?.costStatus === 'reported')
  return {
    version: USAGE_VERSION,
    turns: (prior?.turns ?? 0) + 1,
    tokens: {
      input: (prior?.tokens?.input ?? 0) + (Number.isFinite(usage.input) ? usage.input : 0),
      output: (prior?.tokens?.output ?? 0) + (Number.isFinite(usage.output) ? usage.output : 0),
    },
    costMicroUsd: (prior?.costMicroUsd ?? 0) + (known ? cost : 0),
    costStatus: known
      ? (priorUnknown ? 'partial' : 'reported')
      : (priorUnknown ? 'unknown' : priorKnown ? 'partial' : 'unknown'),
  }
}
