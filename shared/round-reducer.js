// 轮次状态的唯一转移函数：只读事件，不碰 IO、时间和随机数。
import { ROUND_STATUS, STAGE_STATE, STAGE_TRANSITIONS } from './states.js'
import { ROUND_STATE_FIELDS } from './work-round.js'
import { EVENT_KIND, eventInfoOf, eventVersionsOf } from './round-events.js'
import { activateStage, passStage, rewindTo } from './stage-transitions.js'
// 域事件现在是 `<域>.applied`；payload 仍是字段补丁，语义 payload 随后逐域替换。
const APPLIED = /^(plan|stage|delivery|review|turn|usage|pause|round)\.applied$/
const applyPatch = (state, payload) => {
  const next = { ...state }
  // 阶段状态变化：逐阶段 from → to，不重写整份数组。
  if (Array.isArray(payload?.stages)) {
    const stages = Array.isArray(next.stages) ? [...next.stages] : []
    for (const change of payload.stages) {
      const current = stages[change?.stage]
      if (current === undefined) continue
      const from = change?.from
      const to = change?.to
      if (current.state !== from) {
        throw new Error(`阶段状态已经变了：stage ${change.stage} 现在是 ${current.state}，事件写的是 ${from}`)
      }
      if (!Object.values(STAGE_STATE).includes(to) || !(STAGE_TRANSITIONS[from] ?? []).includes(to)) {
        throw new Error(`阶段转移不合法：stage ${change.stage} ${from} → ${to}`)
      }
      stages[change.stage] = { ...current, state: to }
    }
    next.stages = stages
  }
  // 语义变化集：字段名 + 变化前后；删除用 removed 标记。
  for (const change of Array.isArray(payload?.changes) ? payload.changes : []) {
    if (typeof change?.field !== 'string') continue
    if (change.removed === true) delete next[change.field]
    else next[change.field] = change.to
  }
  // 旧事件里的通用补丁形状仍认。
  for (const [field, value] of Object.entries(payload?.fields ?? {})) next[field] = value
  for (const field of payload?.removed ?? []) delete next[field]
  return next
}

// 已经有转移函数的事件；注册表里其余 reduced 事件在实现前只能被严格重放拒绝。
export const IMPLEMENTED_REDUCERS = new Set([
  'wait.opened', 'wait.closed', 'wait.overdue', 'review.synced',
  'question.asked', 'question.answered', 'question.cleared', 'decision.asked', 'decision.answered', 'decision.defaulted',
  'planner.decided', 'contract.approved', 'round.inputs', 'stage.blocked',
  'plan.committed', 'plan.rejected', 'plan.retried', 'plan.high_risk', 'contract.amended',
  'stage.passed', 'stage.activated', 'stage.rewind', 'stage.rework', 'stage.base',
  'stage.scope_granted', 'stage.repaired', 'stage.updated', 'stage.boundary_retry', 'stage.self_check',
  'planner.stop_advice', 'stage.unblocked', 'usage.recorded',
  'stage.verification_only', 'merge.conflict', 'merge.resolved', 'round.idle_surfaced',
  'supplement.requested', 'supplement.consumed', 'review.claims_missing', 'review.retried', 'preview.captured', 'boundary.amended',
  'round.started', 'round.stopped', 'round.rejected', 'round.failed', 'round.superseded',
  'round.reopened', 'round.resumed', 'round.completed', 'budget.raised',
])

export const reduceRound = (state, event, { strict = false } = {}) => {
  const type = typeof event?.type === 'string' ? event.type : ''
  const payload = event?.payload ?? {}
  const version = Number.isInteger(event?.v) ? event.v : 1
  const info = eventInfoOf(type)
  if (info === null) {
    if (strict) throw new Error(`未登记的事件类型：${type}`)
    return state
  }
  if (!eventVersionsOf(type).includes(version)) {
    if (strict) throw new Error(`事件版本不认识：${type} v${version}`)
    return state
  }
  if (APPLIED.test(type) || type === 'round.patched') {
    if (info.kind !== EVENT_KIND.legacy) {
      if (strict) throw new Error(`补丁事件被登记成了 ${info.kind}：${type}`)
      return state
    }
    return applyPatch(state, payload)
  }
  if (info.kind !== EVENT_KIND.reduced) return state
  if (!IMPLEMENTED_REDUCERS.has(type)) {
    if (strict) throw new Error(`事件还没有 reducer：${type}`)
    return state
  }
  switch (type) {
    case 'wait.opened': {
      if (typeof payload.key !== 'string' || payload.key === '') return state
      const waits = Array.isArray(state?.waits) ? state.waits : []
      return { ...state, waits: [...waits.filter(wait => wait?.key !== payload.key), payload] }
    }
    case 'wait.closed': {
      const waits = Array.isArray(state?.waits) ? state.waits : []
      const next = typeof payload.key === 'string' && payload.key !== ''
        ? waits.filter(wait => wait?.key !== payload.key)
        : waits.filter(wait => !(wait?.kind === payload.kind && (payload.stage === null || payload.stage === undefined || wait?.stage === payload.stage)))
      return { ...state, waits: next }
    }
    // 到期只改这一条等待的状态；停不停、重不重试由业务决定。
    case 'wait.overdue': {
      if (typeof payload.key !== 'string' || payload.key === '') return state
      const waits = (Array.isArray(state?.waits) ? state.waits : []).map(wait => (
        wait?.key === payload.key ? { ...wait, expiredAt: payload.at ?? wait.expiredAt } : wait
      ))
      return { ...state, waits }
    }
    // 复核会话的持久检查点：把当前这一拍的完整状态落成事实，重启后从这里恢复。
    // 复核域的语义事件（请求/判定/催问）随后再拆；先让状态不再只活在内存里。
    case 'review.synced':
      return { ...state, review: payload.review ?? null }
    case 'question.asked': {
      // 已经有一张问题卡时不叠第二张；这是同一份等待事实。
      if (typeof state?.openQuestion === 'string' && state.openQuestion.trim() !== '') return state
      const next = { ...state, openQuestion: typeof payload.text === 'string' ? payload.text : '' }
      if (payload.planBlock !== undefined && payload.planBlock !== null) {
        const repeated = typeof state?.lastPlanBlock?.plain === 'string' &&
          state.lastPlanBlock.plain === payload.planBlock.plain
        next.planBlock = { ...payload.planBlock, ...(repeated ? { repeated: true } : {}) }
      }
      return next
    }
    case 'question.answered':
      return { ...state, openQuestion: null, lastPlanBlock: state?.planBlock ?? null, planBlock: null }
    case 'question.cleared':
      return { ...state, openQuestion: null }
    case 'decision.asked':
    case 'decision.answered':
    case 'decision.defaulted':
      return { ...state, pendingDecision: payload.decision ?? null }
    case 'planner.decided':
      return { ...state, lastPlannerDecision: payload.decision ?? null }
    case 'contract.approved':
      return { ...state, contractApproval: 'approved' }
    case 'plan.committed': {
      const next = {
        ...state,
        plan: payload.plan,
        stages: payload.stages,
        contractApproval: payload.contractApproval,
        boundary: payload.boundary,
        planBlock: null,
        lastPlanBlock: null,
        openQuestion: null,
      }
      if (payload.orchestration !== undefined) next.orchestration = payload.orchestration
      return next
    }
    case 'plan.rejected':
      return { ...state, planRejections: Number(payload.count ?? (Number(state?.planRejections) || 0) + 1) }
    case 'plan.retried':
      return { ...state, planRejections: 0 }
    case 'plan.high_risk':
      return { ...state, highRisk: payload.highRisk === true }
    case 'planner.stop_advice':
      return { ...state, stopAdvice: payload.advice ?? null }
    case 'contract.amended': {
      // 乐观并发：读到的合同版本已经不是这一版时，不改状态；命令层会把它当成空写回滚。
      if (payload.contractRevision !== undefined && state?.plan?.contract?.revision !== payload.contractRevision) return state
      const next = {
        ...state,
        plan: payload.plan,
        checkFloors: payload.checkFloors,
        claimNudges: payload.claimNudges,
        contractAmendedAt: payload.contractAmendedAt,
      }
      // 新标准换一个会话边界：基座不会再续旧会话，旧例子和旧结论不跟着下一拍。
      // 只有 v2 起才递增；v1 旧事件重放时保持快照里的 epoch，不凭空改写旧轮次。
      if (version >= 2) next.sessionEpoch = Number(state?.sessionEpoch ?? 0) + 1
      if (payload.stages !== undefined) next.stages = payload.stages
      return next
    }
    case 'round.inputs':
      return { ...state, inputs: payload.inputs ?? null }
    case 'stage.blocked': {
      const value = payload.blocked ?? (payload.stage === undefined ? null : payload)
      return { ...state, blocked: value }
    }
    case 'stage.unblocked': {
      const blocked = state?.blocked ?? null
      if (blocked === null) return state
      if (payload.stage !== undefined && blocked.stage !== payload.stage) return state
      if (payload.reason !== undefined && blocked.reason !== payload.reason) return state
      if (Array.isArray(payload.reasons) && !payload.reasons.includes(blocked.reason)) return state
      return { ...state, blocked: null }
    }
    case 'usage.recorded':
      return { ...state, usage: payload.usage ?? null }
    case 'round.idle_surfaced':
      return { ...state, idleReportedAt: payload.at ?? state?.idleReportedAt ?? null }
    case 'round.started': {
      const snapshot = payload.snapshot
      if (snapshot === undefined || snapshot === null || typeof snapshot !== 'object') return state
      const next = {}
      for (const field of ROUND_STATE_FIELDS) {
        if (snapshot[field] !== undefined) next[field] = snapshot[field]
      }
      return next
    }
    case 'round.stopped':
    case 'round.rejected':
    case 'round.failed':
    case 'round.superseded': {
      const patch = payload.patch !== null && typeof payload.patch === 'object' ? payload.patch : {}
      const applied = Object.fromEntries(Object.entries(patch).filter(([field]) => ROUND_STATE_FIELDS.includes(field)))
      return {
        ...state,
        ...applied,
        status: payload.status ?? state?.status,
        openQuestion: null,
        waits: [],
      }
    }
    case 'round.reopened':
      return {
        ...state,
        status: ROUND_STATUS.active,
        sessionEpoch: Number(state?.sessionEpoch ?? 0) + 1,
        stopReason: null,
        completedAt: null,
        completedCommit: null,
        completion: null,
      }
    case 'round.resumed':
      return {
        ...state,
        status: ROUND_STATUS.active,
        sessionEpoch: Number(state?.sessionEpoch ?? 0) + 1,
        stopReason: null,
      }
    case 'round.completed': {
      const patch = payload.patch !== null && typeof payload.patch === 'object' ? payload.patch : {}
      const applied = Object.fromEntries(Object.entries(patch).filter(([field]) => ROUND_STATE_FIELDS.includes(field)))
      return {
        ...state,
        ...applied,
        status: ROUND_STATUS.completed,
        completedAt: applied.completedAt ?? payload.at ?? state?.completedAt ?? null,
      }
    }
    case 'boundary.amended':
      return { ...state, boundary: payload.boundary ?? state?.boundary ?? null }
    case 'budget.raised': {
      const next = { ...state }
      if (Number.isFinite(payload.budgetTokens)) next.budgetTokens = payload.budgetTokens
      if (Number.isFinite(payload.budgetMicroUsd)) next.budgetMicroUsd = payload.budgetMicroUsd
      return next
    }
    case 'supplement.requested':
      return { ...state, supplement: payload.supplement ?? null }
    case 'supplement.consumed':
      if (payload.stage !== undefined && state?.supplement?.stage !== payload.stage) return state
      return { ...state, supplement: null }
    case 'review.claims_missing':
      return {
        ...state,
        claimNudges: { ...(state?.claimNudges ?? {}), [payload.stage]: payload.count ?? 1 },
      }
    case 'review.retried': {
      const next = {
        ...state,
        reviewRetriedAt: payload.at ?? 0,
        reviewRetried: payload.reviewRetried ?? {
          evidenceId: payload.evidenceId ?? null,
          retried: payload.retried === true,
          at: payload.at ?? 0,
        },
      }
      if (Array.isArray(state?.stages) && state.stages[payload.stage] !== undefined) {
        const stages = structuredClone(state.stages)
        stages[payload.stage].reviewers = Array.isArray(payload.reviewers) ? [...payload.reviewers] : []
        stages[payload.stage].reviewEvidenceId = payload.evidenceId ?? null
        next.stages = stages
      }
      return next
    }
    case 'preview.captured':
      return { ...state, previews: Array.isArray(payload.previews) ? payload.previews : [] }
    case 'stage.passed': {
      const next = { ...state, stages: structuredClone(state?.stages ?? []) }
      return passStage(next, payload.stage, { at: payload.at ?? 0, by: payload.by ?? null, mergeTrailing: payload.mergeTrailing === true, finalTitle: payload.finalTitle ?? null }) === null ? state : next
    }
    case 'stage.activated': {
      const next = { ...state, stages: structuredClone(state?.stages ?? []) }
      return activateStage(next, payload.stage, { at: payload.at ?? 0 }) === null ? state : next
    }
    case 'stage.rewind': {
      const next = { ...state, stages: structuredClone(state?.stages ?? []) }
      if (rewindTo(next, payload.stage, { at: payload.at ?? 0 }) === null) return state
      const stageBases = { ...(state?.stageBases ?? {}) }
      const stageBaseManifests = { ...(state?.stageBaseManifests ?? {}) }
      for (const key of Object.keys(stageBases)) if (Number(key) > payload.stage) delete stageBases[key]
      for (const key of Object.keys(stageBaseManifests)) if (Number(key) > payload.stage) delete stageBaseManifests[key]
      return {
        ...next,
        stageBases,
        stageBaseManifests,
        mergeConflict: null,
        blocked: null,
        lastPlannerDecision: null,
        openQuestion: null,
        sessionEpoch: Number(state?.sessionEpoch ?? 0) + 1,
      }
    }
    case 'stage.rework': {
      if (state?.stages?.[payload.stage]?.state !== STAGE_STATE.active) return state
      const stageRepairs = state?.stageRepairs === undefined ? undefined : { ...state.stageRepairs }
      if (stageRepairs !== undefined) delete stageRepairs[payload.stage]
      return {
        ...state,
        lastPlannerDecision: null,
        mergeConflict: null,
        ...(stageRepairs === undefined ? {} : { stageRepairs }),
        // 重做就是重新开始这一步：这一步的停因随之解除，不再挡住新回合。
        ...(state?.blocked?.stage === payload.stage ? { blocked: null } : {}),
      }
    }
    case 'stage.base': {
      const next = { ...state }
      if (payload.base !== undefined) next.stageBases = { ...(state?.stageBases ?? {}), [payload.stage]: payload.base }
      if (payload.manifest !== undefined) next.stageBaseManifests = { ...(state?.stageBaseManifests ?? {}), [payload.stage]: payload.manifest }
      return next
    }
    case 'stage.scope_granted': {
      const byStage = { ...(state?.scopeGrants ?? {}) }
      const byMember = { ...(byStage[payload.stage] ?? {}) }
      byMember[payload.memberId] = [...new Set([...(byMember[payload.memberId] ?? []), payload.path])]
      byStage[payload.stage] = byMember
      return { ...state, scopeGrants: byStage }
    }
    case 'stage.repaired': {
      const stageRepairs = { ...(state?.stageRepairs ?? {}) }
      if (payload.remove === true) delete stageRepairs[payload.stage]
      else if (payload.repair !== undefined) stageRepairs[payload.stage] = payload.repair
      else stageRepairs[payload.stage] = Number.isInteger(payload.count)
        ? payload.count
        : (Number(stageRepairs[payload.stage]) || 0) + 1
      return { ...state, stageRepairs }
    }
    case 'stage.verification_only': {
      if (state?.stages?.[payload.stage] === undefined) return state
      const stages = structuredClone(state.stages)
      stages[payload.stage].behavior = 'preserve'
      return { ...state, stages }
    }
    case 'merge.conflict': {
      const conflict = payload.conflict ?? null
      if (conflict === null) return state
      return {
        ...state,
        mergeConflict: conflict,
        blocked: state?.blocked?.stage === conflict.stage ? null : state?.blocked,
      }
    }
    case 'merge.resolved': {
      const stage = payload.stage
      const clearConflict = stage === undefined || state?.mergeConflict?.stage === stage
      const clearResolved = stage === undefined || state?.mergeResolved?.stage === stage
      return {
        ...state,
        ...(clearConflict ? { mergeConflict: null } : {}),
        ...(payload.resolvedAt !== undefined
          ? { mergeResolved: { stage, at: payload.resolvedAt } }
          : (clearResolved ? { mergeResolved: null } : {})),
        blocked: stage !== undefined && payload.keepBlocked !== true && state?.blocked?.stage === stage ? null : state?.blocked,
      }
    }
    case 'stage.updated': {
      const next = { ...state }
      const allowed = new Set(['frictions', 'stageDiagnostics', 'highRisk', 'checkFloors', 'stageTimes'])
      for (const [field, value] of Object.entries(payload.fields ?? {})) {
        if (!allowed.has(field)) continue
        if (value === undefined) delete next[field]
        else next[field] = value
      }
      return next
    }
    case 'stage.boundary_retry':
      return {
        ...state,
        boundaryRetries: {
          ...(state?.boundaryRetries ?? {}),
          [payload.key]: Number.isInteger(payload.count) ? payload.count : (Number(state?.boundaryRetries?.[payload.key]) || 0) + 1,
        },
      }
    case 'stage.self_check':
      return {
        ...state,
        selfCheckRetries: {
          ...(state?.selfCheckRetries ?? {}),
          [payload.key]: Number.isInteger(payload.count) ? payload.count : (Number(state?.selfCheckRetries?.[payload.key]) || 0) + 1,
        },
      }
    default:
      return state
  }
}
