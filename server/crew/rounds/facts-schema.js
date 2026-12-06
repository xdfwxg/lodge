// 事实类型登记表：类型名 + 载荷版本。
// 事实一旦写下就不再改；版本只用来让未来的读法知道怎么解释旧事实。
// 未登记的类型不拒绝（前向兼容），但投影会忽略；重建只回放登记过且投影认得的类型。
export const FACT_SCHEMA_VERSION = 1

export const FACT_TYPES = Object.freeze({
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

// 投影认得的类型：重建只回放这些，其余事实留在日志里不影响当前读模型。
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

export const factVersionOf = type => FACT_TYPES[String(type ?? '')] ?? FACT_SCHEMA_VERSION
