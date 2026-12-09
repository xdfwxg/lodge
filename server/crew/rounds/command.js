// 轮次命令层：调用方只交“发生了什么”，状态由纯 reducer 算，快照和事件同事务落库。
// 现在接的是等待事实；其余域迁移时只加 reducer 分支，不再各写一处 updateRound。
import { ROUND_FIELDS, ROUND_STATE_FIELDS } from '../../../shared/work-round.js'
import { reduceRound } from '../../../shared/round-reducer.js'
import { eventKindOf, ownerEventsOf } from '../../../shared/round-events.js'

const stateOf = view => {
  const state = {}
  for (const field of ROUND_FIELDS) state[field] = view?.[field]
  return state
}

// 只比较不在 ROUND_FIELDS 里的生命周期/身份字段；ROUND_FIELDS 的变化由补丁或事件自己声明。
const ROUND_ONLY_STATE_FIELDS = Object.freeze(ROUND_STATE_FIELDS.filter(field => !ROUND_FIELDS.includes(field)))

const snapshotOf = (view, fields) => {
  const state = {}
  for (const field of fields) state[field] = structuredClone(view?.[field])
  return state
}

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right)

// 语义事件路径：变化的轮次字段必须由本次事件的所有者声明，不能靠“视图里恰好改了”。
const assertDeclared = (before, after, events, fields) => {
  const list = Array.isArray(events) ? events : []
  const emitted = new Set(list.map(event => event?.type))
  // 过渡期的字段补丁已经声明了 ROUND_FIELDS；它不覆盖生命周期字段。
  const legacy = list.some(event => eventKindOf(event?.type) === 'legacy')
  for (const field of fields) {
    if (same(before[field], after[field])) continue
    const owners = ownerEventsOf(field)
    if (owners.length > 0 && owners.some(type => emitted.has(type))) continue
    if (legacy && ROUND_FIELDS.includes(field)) continue
    throw new Error(`轮次字段 ${field} 变了，但没有对应事件：${[...emitted].join('、')}`)
  }
}

export const applyRoundEvents = ({ store, roomId, events, touch = true } = {}) => {
  if (!Array.isArray(events) || events.length === 0) return null
  if (typeof store?.updateRound !== 'function') return null
  return store.updateRound(roomId, view => {
    const before = stateOf(view)
    let state = before
    for (const event of events) state = reduceRound(state, event)
    let changed = false
    for (const field of ROUND_FIELDS) {
      if (JSON.stringify(state[field]) !== JSON.stringify(view[field])) {
        view[field] = state[field]
        changed = true
      }
    }
    // 纯状态事件没有改变任何字段就是一次空写：回滚，不留下重复的问题卡/等待。
    // 只记录/投影的事件即使不改状态也照常落日志。
    if (!changed && events.every(event => eventKindOf(event?.type) === 'reduced')) return null
    assertDeclared(before, state, events, ROUND_FIELDS)
    return { events }
  }, { touch })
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
    const stateBefore = snapshotOf(view, ROUND_ONLY_STATE_FIELDS)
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
    // 非 ROUND_FIELDS 的轮次字段不能靠 mutator 偷写；它们必须由语义事件声明。
    assertDeclared(stateBefore, view, events, ROUND_ONLY_STATE_FIELDS)
    return { ...result, events }
  }, storeOptions)
}
