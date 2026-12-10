// 每一拍交给引擎的必需事实：一张表，一个检查函数。
// 包由 taskPackageOf 装配；这里只回答“这一拍缺什么”，不另造一份事实。
// 缺事实的原因通常是平台没读到（证据、契约版本、测试 diff），不是引擎不会。
const has = value => {
  if (value === null || value === undefined) return false
  if (typeof value === 'string') return value.trim() !== ''
  if (Array.isArray(value)) return value.length > 0
  if (typeof value === 'object') return Object.keys(value).length > 0
  return true
}

const contractOf = ctx => ctx.package?.contract ?? ctx.room?.plan?.contract ?? null
const revisionOf = ctx => {
  const revision = ctx.package?.contract?.revision
    ?? ctx.room?.stages?.[ctx.stageIndex]?.contractRevision
    ?? ctx.room?.plan?.contract?.revision
  if (Number.isInteger(revision)) return revision
  // 有契约但没有版本号的旧房：按第 0 版处理，仍能按“旧结论不进新回合”对账。
  return contractOf(ctx) === null ? null : 0
}

// 事实的取法：从任务包/房间/证据里取，取不到就是 null。
const FACT = {
  goal: ctx => (has(ctx.package?.goal) ? ctx.package.goal : null),
  stage: ctx => ctx.package?.stage ?? ctx.room?.stages?.[ctx.stageIndex] ?? null,
  contract: ctx => contractOf(ctx),
  contractRevision: ctx => revisionOf(ctx),
  acceptance: ctx => (Array.isArray(ctx.package?.acceptance) && ctx.package.acceptance.length > 0
    ? ctx.package.acceptance
    : null),
  workPackage: ctx => {
    const workPackage = ctx.package?.workPackage ?? null
    if (workPackage !== null && Array.isArray(workPackage.files) && workPackage.files.length > 0) return workPackage
    // 阶段级交付（没有拆包）也是工作范围：有交付物或 clauseIds 就不算缺。
    const stage = ctx.package?.stage ?? ctx.room?.stages?.[ctx.stageIndex] ?? null
    return stage !== null && (has(stage.deliverable) || has(stage.clauseIds))
      ? { stageScoped: true, title: stage.title ?? '', files: [] }
      : null
  },
  baseline: ctx => {
    const head = ctx.package?.baseline?.head
      ?? ctx.room?.stageBases?.[ctx.stageIndex]
      ?? ctx.room?.startHead
    if (has(head)) return head
    // 没有 VCS 的普通目录：起点事实就是“没有版本基线”，按已提供处理。
    return ctx.room?.repoPath ? null : { plain: true }
  },
  environment: ctx => ctx.package?.environment ?? null,
  planning: ctx => {
    const planning = ctx.package?.planning ?? null
    return planning !== null && (has(planning.engines) || has(planning.handoffBrief))
      ? planning
      : null
  },
  delivery: ctx => {
    const evidence = ctx.evidence ?? (Array.isArray(ctx.messages)
      ? [...ctx.messages].reverse().find(message => (
        message?.kind === 'evidence' &&
        message.meta?.kind === 'result' &&
        (message.meta?.stage ?? 0) === ctx.stageIndex
      ))
      : null) ?? null
    if (evidence === null || evidence === undefined) return null
    const meta = evidence.meta ?? {}
    return {
      id: evidence.id ?? null,
      diff: typeof meta.diff === 'string' ? meta.diff : '',
      files: Array.isArray(meta.changedFiles) ? meta.changedFiles : (Array.isArray(meta.files) ? meta.files : []),
      resultText: typeof meta.resultText === 'string' ? meta.resultText : (evidence.text ?? ''),
    }
  },
  checks: ctx => (Array.isArray(ctx.pending?.acceptance) && ctx.pending.acceptance.length > 0
    ? ctx.pending.acceptance
    : (Array.isArray(ctx.acceptance) && ctx.acceptance.length > 0 ? ctx.acceptance : null)),
  testChanges: ctx => (Array.isArray(ctx.pending?.existingTestChanges) && ctx.pending.existingTestChanges.length > 0
    ? ctx.pending.existingTestChanges
    : (Array.isArray(ctx.testChanges) && ctx.testChanges.length > 0 ? ctx.testChanges : null)),
  priorRejections: ctx => {
    const reworks = Array.isArray(ctx.messages)
      ? ctx.messages.filter(message => message?.kind === 'rework' && (message.meta?.stage ?? 0) === ctx.stageIndex)
      : []
    return reworks.length > 0 ? reworks : null
  },
  trigger: ctx => ctx.trigger ?? ctx.judgment ?? null,
}

// 缺的事实归谁补：目标只有用户能说清；契约/验收/判定原因归规划师；其余是平台没读到。
const FACT_OWNER = Object.freeze({
  goal: 'user',
  contract: 'planner',
  contractRevision: 'planner',
  acceptance: 'planner',
  trigger: 'planner',
  stage: 'platform',
  workPackage: 'platform',
  environment: 'platform',
  delivery: 'platform',
  kind: 'platform',
})

// 给用户看的名字：缺事实的通知里不出现 goal/contractRevision 这类内部键。
const FACT_LABEL = Object.freeze({
  goal: '目标原话',
  stage: '这一步',
  contract: '要求',
  contractRevision: '要求版本',
  acceptance: '验收要求',
  workPackage: '工作范围',
  environment: '工作环境',
  delivery: '交付结果',
  trigger: '这次判定的原因',
  kind: '回合类型',
})

export const ownerOfMissingFacts = (missing = []) => {
  const owners = new Set((Array.isArray(missing) ? missing : []).map(key => FACT_OWNER[key] ?? 'platform'))
  if (owners.has('user')) return 'user'
  if (owners.has('planner')) return 'planner'
  return 'platform'
}

export const missingFactsLabelOf = (missing = []) => (
  (Array.isArray(missing) ? missing : []).map(key => FACT_LABEL[key] ?? key).join('、')
)

// 询问通道：通知里说清下一步谁动，而不是只列一串字段名。
export const factsAskTextOf = owner => (
  owner === 'user'
    ? '需要你补一句目标。'
    : owner === 'planner'
      ? '需要规划师补上这一版要求。'
      : '平台会先记录这一拍，补齐后再发。'
)

// 每种回合的必需事实。可选事实写成 { key, optional: true } 的写法不值得；
// 这里只列必需，其余由构建器按需取。
export const TURN_FACTS = Object.freeze({
  // 方案回合：目标必须有；引擎列表有则带，房间只有一台引擎时由名册兜底，不算缺。
  plan: Object.freeze(['goal']),
  decision: Object.freeze(['contract', 'contractRevision', 'delivery', 'trigger']),
  dispatch: Object.freeze(['goal', 'stage', 'contract', 'contractRevision', 'acceptance', 'workPackage', 'environment']),
  // 返工/重试：NCR 有则带，没有也照样能从阶段、工作包和 note 开工。
  rework: Object.freeze(['goal', 'stage', 'contract', 'contractRevision', 'acceptance', 'workPackage', 'environment']),
  review: Object.freeze(['goal', 'stage', 'contract', 'contractRevision', 'acceptance', 'delivery']),
  supplement: Object.freeze(['goal', 'stage', 'contract', 'contractRevision', 'acceptance', 'delivery']),
  summary: Object.freeze(['goal', 'contract', 'contractRevision', 'delivery']),
})

// 老房间没有契约（contract === null）时，契约类事实不适用，不按缺处理。
const LEGACY_FREE = new Set(['contract', 'contractRevision', 'acceptance'])

export const missingTurnFactsOf = (kind, ctx = {}) => {
  const required = TURN_FACTS[kind]
  if (required === undefined) return { missing: ['kind'], facts: {} }
  const contract = contractOf(ctx)
  const facts = {}
  const missing = []
  for (const key of required) {
    if (contract === null && LEGACY_FREE.has(key)) {
      facts[key] = null
      continue
    }
    const value = FACT[key](ctx)
    facts[key] = value
    if (!has(value)) missing.push(key)
  }
  return { missing, facts }
}
