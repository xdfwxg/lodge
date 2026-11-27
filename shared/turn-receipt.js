// 回合回执的契约检查：基座说它实际拿到了什么，业务对照自己要求了什么。
// 只回答“两边对不对得上”，不重判业务；对不上就记一条事实，不猜谁对。
export const CLOSURE_TOOL = Object.freeze({
  planner: 'submit_plan',
  executor: 'submit_work',
  verifier: 'submit_verdict',
})

export const closureToolOf = roleKind => CLOSURE_TOOL[roleKind] ?? ''

// 返回 null 表示契约成立；否则是一句人话，写进房间。
export const receiptIssueOf = ({ receipt, roleKind = '' } = {}) => {
  if (receipt === null || typeof receipt !== 'object') return '这一回合没有回执'
  const closure = receipt.closure
  if (closure === null || typeof closure !== 'object') return '回执缺少闭环说明'
  const expected = closureToolOf(roleKind)
  if (expected === '') return null
  const declared = receipt.lease?.closure?.tool
  if (declared !== expected) {
    return `闭环工具与角色不符：这个角色应当交 ${expected}，租约写的是 ${declared ?? '（空）'}`
  }
  if (closure.required !== true) return `租约没有要求 ${expected} 闭环`
  return null
}
