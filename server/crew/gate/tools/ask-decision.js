import { normalizeAskDecision } from '../../../../shared/decision.js'

// 决策卡：用户直接点选，平台只收形状。
export const askDecision = ({ args }) => {
  const result = normalizeAskDecision({ input: args })
  if (result.error !== undefined) return { ok: false, text: result.error }
  return { ok: true, text: '决策卡已提交，等用户选择。', structured: { ok: true, decision: result.decision } }
}
