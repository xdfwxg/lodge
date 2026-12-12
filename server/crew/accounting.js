// 每回合的账本：谁用什么引擎/模型跑的、花了多少 token、费用报没报。
// 只记能拿到的数：引擎没报费用就是 unknown，不拿 0 冒充免费；模型没报就是没有，不拿声明冒充实际。
export const MICRO_PER_USD = 1_000_000

const microOf = value => (
  typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.round(value * MICRO_PER_USD)
    : null
)

export const turnAccountOf = ({ turn = null, member = null } = {}) => {
  const usage = turn?.usage !== null && typeof turn?.usage === 'object' ? turn.usage : null
  const costMicroUsd = microOf(usage?.costUsd)
  const engine = typeof member?.body?.engine === 'string' ? member.body.engine : ''
  // 引擎没报用量（或者这一回合被停下、只报了一部分）时，0 不等于“没用过”。
  // 基座在 digest 里写 usageReported；没写的老回合保持旧行为，按已报处理。
  const tokensReported = usage !== null && turn?.usageReported !== false
  return {
    // 这个仓库里“厂商”就是引擎：复核独立性也按它判。
    ...(engine === '' ? {} : { engine, vendor: engine }),
    ...(typeof turn?.model === 'string' && turn.model !== '' ? { model: turn.model } : {}),
    tokens: {
      input: Number.isFinite(usage?.input) ? usage.input : 0,
      output: Number.isFinite(usage?.output) ? usage.output : 0,
    },
    tokensStatus: tokensReported ? 'reported' : 'unknown',
    costMicroUsd,
    costStatus: costMicroUsd === null ? 'unknown' : 'reported',
    durationMs: Number.isFinite(turn?.durationMs) ? turn.durationMs : null,
  }
}
