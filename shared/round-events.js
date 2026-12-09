// 轮次事件的唯一目录：类型、版本、归属（改状态 / 只记录 / 投影 / 房间级），
// 以及“哪个字段由哪类事件写”的所有权矩阵。reducer 和重放都读这一份。
//
// 注意：`<域>.applied` 和 `round.patched` 是旧的字段补丁事件，只留给旧日志；
// 新的语义事件不要复用 `.applied` 名字，否则会和补丁形状冲突。

export const EVENT_KIND = Object.freeze({
  reduced: 'reduced',
  ignored: 'ignored',
  projection: 'projection',
  roomOnly: 'roomOnly',
  legacy: 'legacy',
})

const reduced = (writes = [], versions = [1]) => ({ v: versions[versions.length - 1], versions, kind: EVENT_KIND.reduced, writes })

// 语义事件：只写“发生了什么”，载荷自带重放所需的数据。
export const SEMANTIC_EVENTS = Object.freeze({
  // 轮次生命周期
  'round.started': reduced(['goal', 'constraints', 'inputs', 'boundary', 'gate', 'orchestration', 'budgetMicroUsd', 'budgetTokens', 'startHead', 'origin', 'previousRoundId', 'plan', 'stages', 'contractRevision', 'planRevision', 'contractApproval'], [1, 2]),
  'round.stopped': reduced(['status', 'stopReason', 'openQuestion', 'waits']),
  'round.rejected': reduced(['status', 'stopReason', 'openQuestion', 'waits']),
  'round.failed': reduced(['status', 'stopReason', 'openQuestion', 'waits']),
  'round.superseded': reduced(['status', 'stopReason', 'supersededByRoundId', 'supersedeReason', 'openQuestion', 'waits']),
  'round.reopened': reduced(['status', 'sessionEpoch', 'stopReason', 'completedAt', 'completedCommit', 'completion']),
  'round.resumed': reduced(['status', 'sessionEpoch', 'stopReason']),
  'round.completed': reduced(['status', 'completedAt', 'completedCommit', 'completion', 'workspaceHead']),
  'round.idle_surfaced': reduced(['idleReportedAt']),

  // 计划 / 合同 / 决策 / 等待
  'plan.committed': reduced(['plan', 'stages', 'contractRevision', 'planRevision', 'contractApproval', 'boundary', 'orchestration', 'gate', 'planBlock', 'lastPlanBlock', 'openQuestion']),
  'plan.rejected': reduced(['planRejections']),
  'plan.retried': reduced(['planRejections']),
  'plan.high_risk': reduced(['highRisk']),
  'plan.blocked': reduced(['planBlock', 'lastPlanBlock', 'openQuestion']),
  'plan.recommitted': reduced(['plan', 'stages', 'contractRevision', 'planRevision']),
  'question.asked': reduced(['openQuestion', 'planBlock']),
  'question.answered': reduced(['openQuestion', 'planBlock', 'lastPlanBlock']),
  'question.cleared': reduced(['openQuestion']),
  'decision.asked': reduced(['pendingDecision']),
  'decision.answered': reduced(['pendingDecision', 'decisions']),
  'contract.approved': reduced(['contractApproval']),
  'contract.amended': reduced(['plan', 'stages', 'contractRevision', 'planRevision', 'checkFloors', 'claimNudges', 'contractAmendedAt']),
  'round.inputs': reduced(['inputs']),
  'boundary.amended': reduced(['boundary']),
  'planner.decided': reduced(['lastPlannerDecision']),
  'planner.stop_advice': reduced(['stopAdvice']),

  // 阶段
  'stage.transitioned': reduced(['stages', 'stageBases', 'stageBaseManifests', 'mergeConflict', 'blocked', 'lastPlannerDecision', 'openQuestion', 'sessionEpoch']),
  'stage.passed': reduced(['stages']),
  'stage.activated': reduced(['stages']),
  'stage.rewind': reduced(['stages', 'stageBases', 'stageBaseManifests', 'mergeConflict', 'blocked', 'lastPlannerDecision', 'openQuestion', 'sessionEpoch']),
  'stage.rework': reduced(['lastPlannerDecision', 'mergeConflict', 'stageRepairs']),
  'stage.blocked': reduced(['blocked']),
  'stage.unblocked': reduced(['blocked']),
  'stage.scope_granted': reduced(['scopeGrants']),
  'stage.base': reduced(['stageBases', 'stageBaseManifests']),
  'stage.repaired': reduced(['stageRepairs']),
  'stage.updated': reduced(['frictions', 'stageDiagnostics', 'highRisk', 'checkFloors', 'stageTimes']),
  'stage.boundary_retry': reduced(['boundaryRetries']),
  'stage.self_check': reduced(['selfCheckRetries']),
  'stage.verification_only': reduced(['stages']),
  'stage.dispatch': { v: 1, kind: EVENT_KIND.ignored, writes: [] },
  'dispatch.queued': reduced([]),

  // 复核 / 补交
  'review.requested': reduced(['review', 'waits']),
  'review.synced': reduced(['review']),
  'review.verdict': reduced([]),
  'review.settled': reduced(['review', 'waits']),
  'review.retried': reduced(['reviewRetried', 'reviewRetriedAt', 'stages']),
  'review.claims_missing': reduced(['claimNudges']),
  'supplement.requested': reduced(['supplement']),
  'supplement.consumed': reduced(['supplement']),

  // 交付 / 合并 / 用量
  'delivery.completed': reduced(['completedAt', 'completedCommit', 'completion', 'workspaceHead']),
  'delivery.candidate': reduced(['workspaceHead']),
  'merge.conflict': reduced(['mergeConflict', 'blocked']),
  'merge.resolved': reduced(['mergeConflict', 'mergeResolved', 'blocked']),
  'preview.captured': reduced(['previews']),
  'usage.recorded': reduced(['usage']),
  'budget.raised': reduced(['budgetMicroUsd', 'budgetTokens']),

  // 已有 reducer 的等待事实
  'wait.opened': reduced(['waits']),
  'wait.closed': reduced(['waits']),
  'wait.overdue': reduced(['waits']),
})

// 事实类型：由 projector 拥有，reducer 不重复应用。
export const FACT_EVENT_TYPES = Object.freeze({
  'contract.proposed': 1,
  'contract.approved': 1,
  'contract.amended': 1,
  'plan.proposed': 1,
  'obligation.created': 1,
  'obligation.assigned': 1,
  'obligation.completed': 1,
  'obligation.failed': 1,
  'obligation.rewound': 1,
  'task.package': 1,
  'check.receipt': 1,
  'assignment.created': 1,
  'assignment.sent': 1,
  'assignment.submitted': 1,
  'assignment.closed': 1,
  'handoff.recorded': 1,
  'evidence.recorded': 1,
  'verdict.recorded': 1,
  'boundary.denied': 1,
  'ncr.opened': 1,
  'ncr.closed': 1,
  'baseline': 1,
  'delivery.snapshot': 1,
  'effect.applied': 1,
  'round.idle_surfaced': 1,
})

// 只重建这些：重建器从事实日志重放，其余事实留在日志里。
export const PROJECTED_FACT_TYPES = Object.freeze(new Set([
  'contract.proposed',
  'contract.approved',
  'contract.amended',
  'obligation.created',
  'obligation.assigned',
  'obligation.completed',
  'obligation.failed',
  'obligation.rewound',
  'ncr.opened',
  'ncr.closed',
  'baseline',
  'delivery.snapshot',
]))

// 只记录、不改轮次状态的历史/诊断事件。
const IGNORED_TYPES = new Set([
  'state.violation',
  'stage.slow',
  'stage.dispatch_failed',
  'stage.merge_conflict',
  'stage.merge_repair_failed',
  'review.acceptance',
  'review.cancelled',
  'review.check_stuck',
  'review.context_unwritten',
  'review.contract_gap_routed',
  'review.copy_repaired',
  'review.env_unwritten',
  'review.gap_deferred',
  'review.incomplete',
  'review.passed',
  'review.platform_stalled',
  'review.restarted',
  'review.reused',
  'review.rework_routed',
  'review.short_circuit',
  'review.timeout',
  'planner.resume',
  'planner.rewind',
  'planner.stop_deferred',
  'approval.expired',
  'approval.requested',
  'approval.shape_allowed',
  'approval.shape_granted',
  'approval.timeout',
  'dispatch.context_unwritten',
  'dispatch.env_unwritten',
  'history.brief',
  'probe.review_patch',
  'narration.requested',
  'room.progress',
  'room.supervisor',
  'room.supervisor_cleared',
  'room.memory.optout',
  'room.prune',
  'room.webhook',
])

// 房间级事件：不参与轮次重放。
const ROOM_ONLY_PREFIXES = Object.freeze([
  'room.',
  'chat.',
  'promise.',
  'member.',
  'planner.',
])
const ROOM_ONLY_TYPES = new Set([
  'room',
  'message',
  'fact',
  'forget',
  'observe',
  'settle',
  'stop',
  'verdict',
  'alive',
])

const LEGACY_PATCH = /^(plan|stage|delivery|review|turn|usage|pause|round)\.applied$/

const infoOfSemantic = (type) => {
  const entry = SEMANTIC_EVENTS[type]
  return entry === undefined ? null : entry
}

export const eventInfoOf = (type = '') => {
  const name = String(type)
  const semantic = infoOfSemantic(name)
  if (semantic !== null) return semantic
  if (LEGACY_PATCH.test(name) || name === 'round.patched') {
    return { v: 1, kind: EVENT_KIND.legacy, writes: '*' }
  }
  if (FACT_EVENT_TYPES[name] !== undefined) return { v: FACT_EVENT_TYPES[name], kind: EVENT_KIND.projection, writes: [] }
  if (IGNORED_TYPES.has(name)) return { v: 1, kind: EVENT_KIND.ignored, writes: [] }
  if (ROOM_ONLY_TYPES.has(name)) return { v: 1, kind: EVENT_KIND.roomOnly, writes: [] }
  if (ROOM_ONLY_PREFIXES.some(prefix => name.startsWith(prefix))) return { v: 1, kind: EVENT_KIND.roomOnly, writes: [] }
  return null
}

export const eventVersionsOf = (type = '') => {
  const info = eventInfoOf(type)
  if (info === null) return []
  if (info.kind === EVENT_KIND.legacy) return [1]
  if (info.kind === EVENT_KIND.projection) return [FACT_EVENT_TYPES[String(type)] ?? 1]
  return info.versions ?? [info.v]
}

export const eventKindOf = (type = '') => eventInfoOf(type)?.kind ?? null

// 字段 → 事件所有权。每个轮次业务字段必须在这里有且只有一个所有者组；
// 旧补丁事件不参与矩阵，否则所有字段都会被 `*.applied` 覆盖，门禁失去意义。
export const ROUND_FIELD_OWNERS = Object.freeze({
  // 生命周期与身份：只由 round.* 写。
  id: ['round.started'],
  goalId: ['round.started'],
  roomId: ['round.started'],
  projectId: ['round.started'],
  ordinal: ['round.started'],
  name: ['round.started'],
  startedAt: ['round.started'],
  autoDeliver: ['round.started'],
  status: ['round.started', 'round.stopped', 'round.rejected', 'round.failed', 'round.superseded', 'round.reopened', 'round.completed'],
  stopReason: ['round.stopped', 'round.rejected', 'round.failed', 'round.superseded', 'round.reopened'],
  goal: ['round.started'],
  plan: ['plan.committed', 'contract.amended'],
  contractRevision: ['plan.committed', 'contract.amended'],
  planRevision: ['plan.committed', 'contract.amended'],
  contractApproval: ['plan.committed', 'contract.approved'],
  obligations: ['obligation.created', 'obligation.assigned', 'obligation.completed', 'obligation.failed', 'obligation.rewound'],
  baseline: ['baseline'],
  deliverySnapshot: ['delivery.snapshot'],
  idleReportedAt: ['round.idle_surfaced'],
  inputs: ['round.started', 'round.inputs'],
  boundary: ['round.started', 'plan.committed', 'boundary.amended'],
  stages: ['round.started', 'plan.committed', 'contract.amended', 'stage.transitioned', 'stage.passed', 'stage.activated', 'stage.rewind', 'stage.verification_only', 'review.retried'],
  gate: ['round.started', 'plan.committed'],
  orchestration: ['round.started', 'plan.committed'],
  constraints: ['round.started', 'plan.committed'],
  usage: ['usage.recorded'],
  budgetMicroUsd: ['round.started', 'budget.raised'],
  budgetTokens: ['round.started', 'budget.raised'],
  openQuestion: ['plan.committed', 'plan.blocked', 'question.asked', 'question.answered', 'question.cleared', 'round.stopped', 'round.rejected', 'round.failed', 'round.superseded', 'stage.transitioned', 'stage.rewind'],
  planBlock: ['plan.committed', 'plan.blocked', 'question.asked', 'question.answered'],
  lastPlanBlock: ['plan.committed', 'plan.blocked', 'question.answered'],
  lastPlannerDecision: ['planner.decided', 'stage.transitioned', 'stage.rewind', 'stage.rework'],
  pendingDecision: ['decision.asked', 'decision.answered'],
  planRejections: ['plan.rejected'],
  stopAdvice: ['planner.stop_advice'],
  sessionEpoch: ['round.reopened', 'stage.transitioned', 'stage.rewind'],
  waits: ['wait.opened', 'wait.closed', 'wait.overdue', 'review.requested', 'review.settled', 'round.stopped', 'round.rejected', 'round.failed', 'round.superseded'],
  review: ['review.requested', 'review.synced', 'review.settled'],
  blocked: ['stage.blocked', 'stage.unblocked', 'stage.transitioned', 'stage.rewind', 'merge.conflict', 'merge.resolved'],
  mergeConflict: ['merge.conflict', 'merge.resolved', 'stage.transitioned', 'stage.rewind', 'stage.rework'],
  mergeResolved: ['merge.resolved'],
  previews: ['preview.captured'],
  reviewRetriedAt: ['review.retried'],
  reviewRetried: ['review.retried'],
  highRisk: ['plan.high_risk', 'stage.updated'],
  contractAmendedAt: ['contract.amended'],
  claimNudges: ['review.claims_missing', 'contract.amended'],
  checkFloors: ['contract.amended', 'stage.updated'],
  scopeGrants: ['stage.scope_granted'],
  boundaryRetries: ['stage.boundary_retry'],
  selfCheckRetries: ['stage.self_check'],
  supplement: ['supplement.requested', 'supplement.consumed'],
  stageRepairs: ['stage.repaired', 'merge.conflict', 'stage.rework'],
  stageDiagnostics: ['stage.updated'],
  frictions: ['stage.updated'],
  stageTimes: ['stage.updated'],
  stageBases: ['stage.transitioned', 'stage.base', 'stage.rewind'],
  stageBaseManifests: ['stage.transitioned', 'stage.base', 'stage.rewind'],
  startHead: ['round.started'],
  workspaceHead: ['round.started', 'delivery.candidate', 'delivery.completed'],
  completedAt: ['round.completed', 'delivery.completed', 'round.reopened'],
  completedCommit: ['round.completed', 'delivery.completed', 'round.reopened'],
  completion: ['round.completed', 'delivery.completed', 'round.reopened'],
  decisions: ['decision.answered'],
  origin: ['round.started'],
  previousRoundId: ['round.started'],
  supersededByRoundId: ['round.superseded'],
  supersedeReason: ['round.superseded'],
})

export const ownerEventsOf = field => ROUND_FIELD_OWNERS[field] ?? []
