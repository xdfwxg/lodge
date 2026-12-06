// 步骤身份：同一轮里稳定，不随阶段序号或标题改版漂移；跨轮不合并，因为 goal 可以跨轮。
const isWorkStage = stage => stage?.kind === 'deliverable' && stage?.spine !== true

const sameStep = (previous, next) => (
  previous !== undefined && (
    previous.title === next.title ||
    (Array.isArray(previous.clauseIds) && Array.isArray(next.clauseIds)
      && previous.clauseIds.some(id => next.clauseIds.includes(id)))
  )
)

export const stepKeyOf = (goalId, roundId, index) => `${goalId}:${roundId}:step-${index}`

// 合同改版只把受影响的步骤切到新版本；没受影响的步骤保持原版本。
export const withContractRevision = ({
  stages,
  revision,
  affectedStages = [],
} = {}) => {
  const affected = new Set(Array.isArray(affectedStages) ? affectedStages : [])
  return (Array.isArray(stages) ? stages : []).map((stage, index) => (
    affected.has(index) ? { ...stage, contractRevision: revision } : stage
  ))
}

// 计划改版时按工作阶段的顺序和标题/条款对上旧 stepId；对不上才发新 id。
export const withStepIdentity = ({
  goalId,
  roundId,
  stages,
  previousStages = [],
  contractRevision = null,
} = {}) => {
  const previousWork = (Array.isArray(previousStages) ? previousStages : []).filter(isWorkStage)
  const used = new Set(previousWork.map(stage => stage.stepId).filter(id => typeof id === 'string' && id !== ''))
  const nextFree = start => {
    let index = start
    while (used.has(stepKeyOf(goalId, roundId, index))) index += 1
    used.add(stepKeyOf(goalId, roundId, index))
    return stepKeyOf(goalId, roundId, index)
  }
  let workIndex = 0
  return (Array.isArray(stages) ? stages : []).map(stage => {
    if (!isWorkStage(stage)) return stage
    const previous = previousWork[workIndex]
    const stepId = sameStep(previous, stage) && typeof previous?.stepId === 'string'
      ? previous.stepId
      : nextFree(workIndex)
    workIndex += 1
    return {
      ...stage,
      stepId,
      ...(contractRevision === null ? {} : { contractRevision }),
    }
  })
}
