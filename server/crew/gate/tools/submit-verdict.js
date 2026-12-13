import { verdictDecisionOf, verdictInputError } from '../../../../shared/judgment.js'
import { clauseIdOf, coverageTextMatches } from '../../../../shared/contract.js'

// 契约要求里没被覆盖的那几条：id 对得上，或说的话对得上，都算覆盖。
// 只要求覆盖“平台判不了”的那几条：判得了的要求不用验收员复述，平台自己的事实更强。
const missingRequirementsOf = (context, coverage) => {
  const entries = Array.isArray(coverage) ? coverage : []
  return (Array.isArray(context?.requirements) ? context.requirements : [])
    .filter(requirement => requirement?.needsYou !== false)
    .filter(requirement => !entries.some(entry => {
      const id = clauseIdOf(entry?.clauseId)
      return (id !== '' && id === clauseIdOf(requirement.id)) || coverageTextMatches(entry, requirement.statement)
    }))
}

// 判定规则只有一份（shared/judgment.js）：工具收下的，业务也一定收下。
// 这里只多做一件工具特有的事：按 .crew/gate-context.json 核对契约要求有没有被覆盖。
export const submitVerdict = ({ args, reason, env }) => {
  const reviewContext = env.gateContext()
  if (reviewContext !== null && reviewContext.review !== true) {
    return { ok: false, text: '这一步不是验收回合；判定只能在复核里提交。' }
  }
  const error = verdictInputError(args)
  if (error !== null) return { ok: false, text: error }
  const decision = verdictDecisionOf(args.decision)
  const outsideDiff = typeof args.outsideDiff === 'string' ? args.outsideDiff.trim() : ''
  if (decision === 'PASS') {
    const raw = Array.isArray(args.coverage) ? args.coverage : []
    const context = env.gateContext()
    if (context !== null) {
      const missing = missingRequirementsOf(context, raw)
      if (missing.length > 0) {
        return {
          ok: false,
          text: [
            '覆盖表还差这几条契约要求（clauseId 或要求原文原样写进 coverage.item）：',
            ...missing.map(item => `- [${item.id}] ${item.statement}`),
          ].join('\n'),
        }
      }
    }
  }
  const findings = Array.isArray(args.findings) ? args.findings.slice(0, 10) : []
  const protectedFiles = Array.isArray(args.protectedFiles)
    ? args.protectedFiles
      .filter(item => typeof item === 'string' && item.trim() !== '')
      .map(item => item.trim().replaceAll('\\', '/').replace(/^\.\//, ''))
    : []
  return {
    ok: true,
    text: `已收到验收判定：${decision === 'PASS' ? '通过' : '不通过'}`,
    structured: {
      ok: true,
      decision,
      reason,
      findings,
      outsideDiff,
      protectedFiles,
    },
  }
}
