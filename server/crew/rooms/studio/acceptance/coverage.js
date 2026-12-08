// PASS 的覆盖表必须对得上这一阶段真正要交的东西：有契约时按 clause id，老房间退回交付物/目标文本。
import { clauseIdOf, coverageKeyOf, coverageTextMatches as textMatches, visualClauseIdsOf } from '../../../../../shared/contract.js'
import { needsVerifierOf } from './proofs.js'
import { hasLaterWorkStage } from './review-policy.js'

export { textMatches }

// 契约房间里，本阶段的 clause id 就是这一轮要覆盖的要求。
export const coverageClausesOf = ({ room, stageIndex }) => {
  const contract = room?.plan?.contract ?? null
  if (contract === null || !Array.isArray(contract.outcomes)) return []
  const stage = room?.stages?.[stageIndex]
  const ids = Array.isArray(stage?.clauseIds) ? stage.clauseIds : []
  return contract.outcomes.filter(outcome => ids.length === 0 || ids.includes(outcome.id))
}

// 没有契约的老房间：最后一步之前只核本步交付物；最后一步把 plan.done 也核。
export const coverageRequirementsOf = ({ room, stageIndex }) => {
  const stage = room?.stages?.[stageIndex]
  const deliverable = typeof stage?.deliverable === 'string' ? stage.deliverable.trim() : ''
  const done = hasLaterWorkStage(room, stageIndex) || !Array.isArray(room?.plan?.done)
    ? []
    : room.plan.done
  const seen = new Set()
  const requirements = []
  for (const item of [deliverable, ...done]) {
    const text = typeof item === 'string' ? item.trim() : ''
    const key = coverageKeyOf(text)
    if (text === '' || key === '' || seen.has(key)) continue
    seen.add(key)
    requirements.push(text)
  }
  return requirements
}

// 复核时真正要验收员写进 coverage 的要求：平台已经跑绿并绑住这次改动的不用复述，
// 判不了的和没跑过的才要它亲手给证据。复核提示、重试提示和覆盖检查都用这一份口径。
export const coverageNeedsOf = ({ room, stageIndex, acceptance = [] }) => {
  const clauses = coverageClausesOf({ room, stageIndex })
  const items = clauses.length > 0 ? clauses : coverageRequirementsOf({ room, stageIndex })
  const byId = new Map((Array.isArray(acceptance) ? acceptance : []).map(item => [item?.id, item]))
  const needs = items.filter(item => typeof item === 'string' || needsVerifierOf(byId.get(item.id)))
  // 视觉结果里要人判断的那部分由人看过再定，验收员不替人签这个字。
  const humanVisualIds = visualClauseIdsOf({
    plan: room?.plan ?? null,
    stage: room?.stages?.[stageIndex] ?? null,
    kind: 'judgment',
  })
  return needs.filter(item => typeof item === 'string' || !humanVisualIds.has(item.id))
}

const covered = (entry, requirement) => {
  if (requirement !== null && typeof requirement === 'object') {
    // id 对得上就是它；id 写错（模型自己起名）但说的话对得上，也算覆盖——
    // 判定的是工作，不是标签。两条都不成立才算没覆盖。
    const id = clauseIdOf(entry?.clauseId)
    if (id !== '' && id === requirement.id) return true
    return textMatches(entry, requirement.statement)
  }
  return textMatches(entry, requirement)
}

// 返回没被覆盖的要求；契约要求返回 { id, statement }，老房间返回字符串。
export const coverageGapsOf = ({ coverage, requirements }) => (
  requirements.filter(requirement => (
    !Array.isArray(coverage) || !coverage.some(entry => covered(entry, requirement))
  ))
)
