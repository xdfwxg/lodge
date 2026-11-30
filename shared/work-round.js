export const ROUND_FIELDS = Object.freeze([
  'goal',
  'plan',
  'stages',
  'gate',
  'orchestration',
  'constraints',
  'usage',
  'budgetMicroUsd',
  'budgetTokens',
  'openQuestion',
  'lastPlannerDecision',
  'pendingDecision',
  'planRejections',
  'autoCheck',
  'stopAdvice',
  'blocked',
  'mergeConflict',
  'mergeResolved',
  'previews',
  'reviewRetriedAt',
  // 复核依据：每位验收员的身体有没有探针证据；判定据此标成“参考”，交付前由人决定。
  'reviewBasis',
  // 完成关：最后一票通过了，但这一轮没有任何一位有实测记录的验收员；结果等人看一眼。
  'pendingSignoff',
  // 人确认完成的那一步：交付记录据此写清“没有实测记录，由人确认”。
  'humanSignoff',
  // 这一步是不是高风险：高风险要有实测过的验收员，完成时还要有独立复核。
  'highRisk',
  // 最近一次改契约的时间：复核交接的身份要带上它，改过契约的再复核不是重复。
  'contractAmendedAt',
  // 交回形状的对账状态（催过没有、哪条要求的旧命令从哪一刻起作废）：跟着轮次走，也要能被房间读到。
  'claimNudges',
  'checkFloors',
  // 合并冲突的自动修复次数：写在轮次上，界面和投影要读得到。
  'stageRepairs',
  // 派活回合没跑完时平台自己补派的次数：一步只补一次，之后才交给人。
  'dispatchRetries',
  'stageDiagnostics',
  'frictions',
  // 每个回合花了多久、是谁花的：收盘时算「这一步慢在哪」的唯一事实来源。
  'stageTimes',
  'stageBases',
  'stageBaseManifests',
  'startHead',
  'workspaceHead',
  'completedAt',
  'completedCommit',
  'completion',
  'decisions',
  'origin',
  'previousRoundId',
  'supersededByRoundId',
  'supersedeReason',
])

export const workRoundIdOf = value => (
  typeof value?.workRoundId === 'string' && value.workRoundId !== ''
    ? value.workRoundId
    : typeof value?.meta?.workRoundId === 'string' && value.meta.workRoundId !== ''
      ? value.meta.workRoundId
      : null
)
