// 轮次命令层：调用方只交“发生了什么”，状态由纯 reducer 算，快照和事件同事务落库。
// 现在接的是等待事实；其余域迁移时只加 reducer 分支，不再各写一处 updateRound。
import { ROUND_FIELDS } from '../../../shared/work-round.js'
import { reduceRound } from '../../../shared/round-reducer.js'

const stateOf = view => {
  const state = {}
  for (const field of ROUND_FIELDS) state[field] = view?.[field]
  return state
}

export const applyRoundEvents = ({ store, roomId, events } = {}) => {
  if (!Array.isArray(events) || events.length === 0) return null
  if (typeof store?.updateRound !== 'function') return null
  return store.updateRound(roomId, view => {
    let state = stateOf(view)
    for (const event of events) state = reduceRound(state, event)
    for (const field of ROUND_FIELDS) {
      if (JSON.stringify(state[field]) !== JSON.stringify(view[field])) view[field] = state[field]
    }
    return { events }
  })
}


// 轮次写入的唯一入口：调用方照旧提供 mutator，命令层把变化算成字段补丁，
// 由 reducer 应用后写回快照，并把补丁作为事件落库。域的语义事件随后再拆。
const DOMAIN_BY_PREFIX = Object.freeze({
  plan: 'plan', contract: 'plan', question: 'plan', decision: 'plan',
  stage: 'stage',
  delivery: 'delivery', obligation: 'delivery', merge: 'delivery',
  review: 'review',
  turn: 'turn',
  usage: 'usage',
  pause: 'pause',
  round: 'round', room: 'round', stop: 'round', settle: 'round', supervisor: 'round',
})

const DOMAIN_BY_FIELD = Object.freeze({
  plan: 'plan',
  planRejections: 'plan',
  planBlock: 'plan',
  pendingDecision: 'plan',
  openQuestion: 'plan',
  lastPlannerDecision: 'plan',
  contractApproval: 'plan',
  stages: 'stage',
  stageTimes: 'stage',
  stageBases: 'stage',
  stageBaseManifests: 'stage',
  stageDiagnostics: 'stage',
  stageRepairs: 'stage',
  claimNudges: 'stage',
  checkFloors: 'stage',
  deliverySnapshot: 'delivery',
  completion: 'delivery',
  completedAt: 'delivery',
  completedCommit: 'delivery',
  mergeConflict: 'delivery',
  mergeResolved: 'delivery',
  previews: 'delivery',
  usage: 'usage',
  budgetMicroUsd: 'round',
  budgetTokens: 'round',
  review: 'review',
  waits: 'review',
  reviewRetriedAt: 'review',
})

// 阶段数组只改了状态时，事件写成逐阶段的 from → to，而不是整份数组。
const onlyStateChanges = (beforeStages, afterStages) => {
  if (!Array.isArray(beforeStages) || !Array.isArray(afterStages)) return false
  if (beforeStages.length !== afterStages.length) return false
  const withoutState = stage => {
    if (stage === null || typeof stage !== 'object') return stage
    const { state: _state, ...rest } = stage
    return rest
  }
  return beforeStages.every((before, index) => (
    JSON.stringify(withoutState(before)) === JSON.stringify(withoutState(afterStages[index]))
  ))
}

const stateTransitions = (beforeStages, afterStages) => beforeStages
  .map((before, index) => ({ stage: index, from: before?.state, to: afterStages[index]?.state }))
  .filter(change => change.from !== change.to)

const domainOf = (events, fields, requested) => {
  if (typeof requested === 'string' && requested !== '') return requested
  for (const event of Array.isArray(events) ? events : []) {
    const prefix = String(event?.type ?? '').split('.')[0]
    if (DOMAIN_BY_PREFIX[prefix] !== undefined) return DOMAIN_BY_PREFIX[prefix]
  }
  for (const field of fields) {
    if (DOMAIN_BY_FIELD[field] !== undefined) return DOMAIN_BY_FIELD[field]
  }
  return 'round'
}

export const applyRoundChange = (store, roomId, mutate, options = {}) => {
  if (typeof store?.updateRound !== 'function' || typeof mutate !== 'function') return null
  const { domain: requestedDomain = '', ...storeOptions } = options ?? {}
  return store.updateRound(roomId, view => {
    const before = {}
    for (const field of ROUND_FIELDS) before[field] = structuredClone(view?.[field])
    const result = mutate(view)
    if (result === null || result === undefined || result === false) return result
    const changes = []
    const stageTransitions = []
    for (const field of ROUND_FIELDS) {
      const after = view?.[field]
      if (after === undefined && before[field] !== undefined) {
        changes.push({ field, from: before[field], removed: true })
        continue
      }
      if (JSON.stringify(after) === JSON.stringify(before[field])) continue
      if (field === 'stages' && onlyStateChanges(before.stages, after)) {
        stageTransitions.push(...stateTransitions(before.stages, after))
        continue
      }
      changes.push({ field, from: before[field], to: after })
    }
    const events = [...(result.events ?? [])]
    if (changes.length === 0 && stageTransitions.length === 0) return { ...result, events }
    // 阶段状态变化必须带一条阶段意图事件（passed / activated / rewind 等）；
    // 没有意图就说明有写入绕过了阶段转移，命令层直接拒绝。
    if (stageTransitions.length > 0 && !events.some(event => String(event?.type ?? '').startsWith('stage.'))) {
      throw new Error('阶段状态变化缺少阶段意图事件')
    }
    const domain = domainOf(result.events, changes.map(change => change.field), requestedDomain)
    const payload = { changes }
    if (stageTransitions.length > 0) payload.stages = stageTransitions
    const patchEvent = { type: `${domain}.applied`, payload }
    events.push(patchEvent)
    const next = reduceRound(before, patchEvent)
    for (const field of ROUND_FIELDS) {
      if (next[field] === undefined) delete view[field]
      else view[field] = next[field]
    }
    return { ...result, events }
  }, storeOptions)
}
