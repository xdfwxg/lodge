// 一回合用哪些工具收口，取决于这一回合在做什么：
// 规划师可能交方案、给退回决定、问人、叫停或退回一步；执行官只交结果；验收员只交判定。
// 租约声明整组，任一命中即闭环——不是谁都能关，只有这组能关。
export const CLOSURE_TOOLS = Object.freeze({
  planner: [
    'submit_plan',
    'submit_decision',
    'ask_decision',
    'ask_question',
    'stop_round',
    'resume_round',
    'rewind_stage',
    'adjust_member_model',
    'amend_acceptance',
  ],
  executor: ['submit_work'],
  verifier: ['submit_verdict'],
})

export const closureToolsOf = roleKind => CLOSURE_TOOLS[roleKind] ?? []

// 回合回执的契约检查：基座说它实际拿到了什么，业务对照自己要求了什么。
// 只回答“两边对不对得上”，不重判业务；对不上就记一条事实，不猜谁对。
export const receiptIssueOf = ({ receipt, roleKind = '' } = {}) => {
  if (receipt === null || typeof receipt !== 'object') return '这一回合没有回执'
  const closure = receipt.closure
  if (closure === null || typeof closure !== 'object') return '回执缺少闭环说明'
  const expected = closureToolsOf(roleKind)
  if (expected.length === 0) return null
  const declared = Array.isArray(receipt.lease?.closure?.tools) ? receipt.lease.closure.tools : []
  const missing = expected.filter(tool => !declared.includes(tool))
  if (missing.length > 0) {
    return `闭环工具与角色不符：这个角色可以交 ${expected.join(' / ')}，租约缺 ${missing.join(' / ')}`
  }
  if (closure.required !== true) return `租约没有要求 ${expected[0]} 闭环`
  return null
}
