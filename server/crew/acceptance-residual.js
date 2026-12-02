// 交付时的验收残余：哪些要求平台能自己判，哪些仍然要人（验收员/人）判断。
// 只读契约和结果，不改行为；数字和清单都从同一份 outcomes 投影出来。
export const acceptanceResidualOf = contract => {
  const outcomes = Array.isArray(contract?.outcomes) ? contract.outcomes.filter(Boolean) : []
  const machine = []
  const residual = []
  const unclassified = []
  for (const outcome of outcomes) {
    const kind = outcome?.acceptance?.kind
    if (kind === 'evidence') machine.push(outcome)
    else if (kind === 'judgment') {
      residual.push({
        id: String(outcome.id ?? ''),
        statement: typeof outcome.statement === 'string' ? outcome.statement : '',
        why: typeof outcome.acceptance?.why === 'string' ? outcome.acceptance.why : '',
      })
    } else unclassified.push(outcome)
  }
  return {
    total: outcomes.length,
    machine: machine.length,
    judgment: residual.length,
    unclassified: unclassified.length,
    residual,
  }
}
