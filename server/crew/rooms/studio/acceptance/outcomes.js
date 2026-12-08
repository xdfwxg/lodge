import { evidenceView } from '../../../evidence.js'
// 整轮目标的每条要求，分别由哪一步的证明覆盖：收口前机器自己对一次账。
// 单步复核已经要求“这一步的证明跑绿”，这里回答的是跨步骤的那一问：
// 整轮目标的每条要求，所属那一步有没有跑绿的证明。
export const outcomeProofGaps = ({ room, messages = [] }) => {
  const outcomes = Array.isArray(room?.plan?.contract?.outcomes) ? room.plan.contract.outcomes : []
  if (outcomes.length === 0) return []
  const stages = Array.isArray(room?.stages) ? room.stages : []
  const gaps = []
  for (const outcome of outcomes) {
    const id = typeof outcome?.id === 'string' ? outcome.id : ''
    if (id === '') continue
    // 只能人判断的要求没有机器证明：它们的完成由复核判定或人看过再定，不在这里要 proof。
    if (outcome?.acceptance?.kind === 'judgment') continue
    const stage = stages.findIndex(item => Array.isArray(item?.clauseIds) && item.clauseIds.includes(id))
    if (stage < 0) {
      gaps.push({ id, stage: null, status: 'no-stage', statement: outcome.statement ?? '' })
      continue
    }
    const evidence = evidenceView(messages).resultForStage(stage)
    const status = typeof evidence?.meta?.proof?.status === 'string' ? evidence.meta.proof.status : 'missing'
    if (status !== 'verified') gaps.push({ id, stage, status, statement: outcome.statement ?? '' })
  }
  return gaps
}
