export const ROUND_FIELDS = Object.freeze([
  'goal',
  'plan',
  // 合同和计划的版本：事实在 room_event，这几个字段是投影，供界面和门禁读。
  'contractRevision',
  'planRevision',
  'contractApproval',
  'obligations',
  // 开工时的起点：HEAD + 已有的脏改动；改动清单和验收都对它。
  'baseline',
  // 交付完成时的追溯快照：之后读快照，不随消息重算。
  'deliverySnapshot',
  // 空转报过一次的状态版本：同一份状态只报一次。
  'idleReportedAt',
  // 这一轮的用户输入：引擎可读的只读文件组，返工和验收都沿用同一份。
  'inputs',
  // 这一轮的边界：计划能写什么、机器的保护检查结果（开工前展示，和回执同一份）。
  'boundary',
  'stages',
  'gate',
  'orchestration',
  'constraints',
  'usage',
  'budgetMicroUsd',
  'budgetTokens',
  'openQuestion',
  // 方案被退回三次后停在等人的事实：给人看的原因、谁能改、给规划师的技术版。
  'planBlock',
  // 上一次停下的原因：同一句再来时卡片要说出“再交一版未必有用”。它必须随轮次落库。
  'lastPlanBlock',
  'lastPlannerDecision',
  'pendingDecision',
  'planRejections',
  'stopAdvice',
  // 退回、重开是一次新的会话边界：基座的会话串按它换，必须随轮次落库。
  'sessionEpoch',
  // 房间在等什么、等谁、等到什么时候：复核与派发的等待事实；人卡本身已经是等待事实。
  'waits',
  // 复核会话的持久检查点：重启后从这里恢复谁在看、看的是哪份证据。
  'review',
  'blocked',
  'mergeConflict',
  'mergeResolved',
  'previews',
  'reviewRetriedAt',
  // 复核重试过的证据：跟着这一轮走，新的一轮不能沿用上一轮的“已经重试过”。
  'reviewRetried',
  // 这一步是不是高风险：它只决定开几位验收员。
  'highRisk',
  // 最近一次改契约的时间：复核交接的身份要带上它，改过契约的再复核不是重复。
  'contractAmendedAt',
  // 交回形状的对账状态（催过没有、哪条要求的旧命令从哪一刻起作废）：跟着轮次走，也要能被房间读到。
  'claimNudges',
  'checkFloors',
  // 执行官当场申请扩包的放行：按阶段/成员记，只属于这一轮。
  'scopeGrants',
  // 边界和自检的重试计数：只属于这一轮，新的一轮从头算。
  'boundaryRetries',
  'selfCheckRetries',
  // 一次性补交事实：跟着轮次走，重启后仍能认出这次补交。
  'supplement',
  // 合并冲突的自动修复次数：写在轮次上，界面和投影要读得到。
  'stageRepairs',
  // 派活回合没跑完时平台自己补派的次数：一步只补一次，之后才交给人。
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

// 重放完整性用的全量清单：比 ROUND_FIELDS 多出生命周期与身份字段。
// 注意：不要用它做 updateRoom 的拒绝清单——status 等字段不属于房间 payload。
export const ROUND_STATE_FIELDS = Object.freeze([
  ...ROUND_FIELDS,
  'id',
  'goalId',
  'roomId',
  'projectId',
  'ordinal',
  'status',
  'name',
  'startedAt',
  'stopReason',
  'autoDeliver',
])
