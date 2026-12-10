// 所有持久状态和派生状态的唯一清单。其他模块引用这里的常量，不再各写一套字符串。

export const ROOM_STATE = Object.freeze({
  idle: 'idle',
  active: 'active',
  paused: 'paused',
  stopped: 'stopped',
})

export const ROOM_STATUS = Object.freeze({
  ...ROOM_STATE,
  archived: 'archived',
})

export const ROUND_STATUS = Object.freeze({
  planning: 'planning',
  active: 'active',
  completed: 'completed',
  rejected: 'rejected',
  failed: 'failed',
  superseded: 'superseded',
  stopped: 'stopped',
})

// 目标跨轮存在；状态只由它下面的轮次投影出来，不手写。
export const GOAL_STATUS = Object.freeze({
  open: 'open',
  done: 'done',
  blocked: 'blocked',
  cancelled: 'cancelled',
})

export const ROUND_EVENT = Object.freeze({
  activate: 'activate',
  complete: 'complete',
  reject: 'reject',
  fail: 'fail',
  supersede: 'supersede',
  stop: 'stop',
  resume: 'resume',
})

export const OPEN_ROUND_STATUSES = new Set([ROUND_STATUS.planning, ROUND_STATUS.active])
export const TERMINAL_ROUND_STATUSES = new Set([
  ROUND_STATUS.completed,
  ROUND_STATUS.rejected,
  ROUND_STATUS.failed,
  ROUND_STATUS.superseded,
  ROUND_STATUS.stopped,
])

export const ROUND_TRANSITIONS = Object.freeze({
  [ROUND_STATUS.planning]: Object.freeze({
    [ROUND_EVENT.activate]: ROUND_STATUS.active,
    [ROUND_EVENT.reject]: ROUND_STATUS.rejected,
    [ROUND_EVENT.stop]: ROUND_STATUS.stopped,
  }),
  [ROUND_STATUS.active]: Object.freeze({
    [ROUND_EVENT.complete]: ROUND_STATUS.completed,
    [ROUND_EVENT.reject]: ROUND_STATUS.rejected,
    [ROUND_EVENT.fail]: ROUND_STATUS.failed,
    [ROUND_EVENT.supersede]: ROUND_STATUS.superseded,
    [ROUND_EVENT.stop]: ROUND_STATUS.stopped,
  }),
  [ROUND_STATUS.completed]: Object.freeze({}),
  [ROUND_STATUS.rejected]: Object.freeze({}),
  [ROUND_STATUS.failed]: Object.freeze({}),
  [ROUND_STATUS.superseded]: Object.freeze({}),
  // 停下的一轮可以接回来：只有“继续”，不能直接完成或退回。
  [ROUND_STATUS.stopped]: Object.freeze({ [ROUND_EVENT.resume]: ROUND_STATUS.active }),
})

// 某个状态收到某个事件会去哪：唯一的轮次转移表只在这里被读。
export const roundTransitionOf = (status, event) => {
  const row = ROUND_TRANSITIONS[status]
  return row === undefined ? null : (row[event] ?? null)
}

// 某个事件把轮次带到哪个状态：从唯一的转移表派生，不另维护一份“事件→终态”。
export const roundTargetOf = event => {
  for (const row of Object.values(ROUND_TRANSITIONS)) {
    if (row[event] !== undefined) return row[event]
  }
  return undefined
}

export const STAGE_STATE = Object.freeze({
  pending: 'pending',
  active: 'active',
  passed: 'passed',
})

// 阶段状态的合法转移：reducer 用它拒绝非法写入；server 的 stage-transitions 是执行者。
// pending → passed 是收尾阶段与最后一道结论一起签掉的特例。
export const STAGE_TRANSITIONS = Object.freeze({
  [STAGE_STATE.pending]: Object.freeze([STAGE_STATE.active, STAGE_STATE.passed]),
  [STAGE_STATE.active]: Object.freeze([STAGE_STATE.passed, STAGE_STATE.pending]),
  [STAGE_STATE.passed]: Object.freeze([STAGE_STATE.active, STAGE_STATE.pending]),
})

export const STAGE_STATUS = Object.freeze({
  ...STAGE_STATE,
  blocked: 'blocked',
  waiting: 'waiting',
})

export const CHAT_PHASE = Object.freeze({
  discussing: 'discussing',
  summarizing: 'summarizing',
  concluded: 'concluded',
})

export const CHAT_EVENT = Object.freeze({
  summarize: 'summarize',
  conclude: 'conclude',
  continue_discuss: 'continue_discuss',
  abort: 'abort',
})

export const CHAT_STATUS = Object.freeze({
  ...CHAT_PHASE,
  idle: 'idle',
  selecting: 'selecting',
  running: 'running',
  thinking: 'thinking',
  paused: 'paused',
  stopped: 'stopped',
  archived: 'archived',
})

export const CHAT_TRANSITIONS = Object.freeze({
  [CHAT_PHASE.discussing]: Object.freeze({
    [CHAT_EVENT.summarize]: CHAT_PHASE.summarizing,
    [CHAT_EVENT.abort]: CHAT_PHASE.discussing,
  }),
  [CHAT_PHASE.summarizing]: Object.freeze({
    [CHAT_EVENT.conclude]: CHAT_PHASE.concluded,
    [CHAT_EVENT.abort]: CHAT_PHASE.discussing,
  }),
  [CHAT_PHASE.concluded]: Object.freeze({
    [CHAT_EVENT.continue_discuss]: CHAT_PHASE.discussing,
  }),
})

export const WORK_ITEM_STATUS = Object.freeze({
  pending: 'pending',
  leased: 'leased',
  done: 'done',
  failed: 'failed',
  cancelled: 'cancelled',
})

export const APPROVAL_STATE = Object.freeze({
  pending: 'pending',
  allowed: 'allowed',
  denied: 'denied',
  expired: 'expired',
})

export const REVIEW_STATE = Object.freeze({
  none: 'none',
  pending: 'pending',
  pass: 'pass',
  reject: 'reject',
  failed: 'failed',
})

export const MEMORY_STATUS = Object.freeze({
  draft: 'draft',
  approved: 'approved',
  rejected: 'rejected',
  deleted: 'deleted',
})

export const PAUSE_REASON = Object.freeze({
  user: 'user',
  member_error: 'member_error',
  approval: 'approval',
  budget: 'budget',
  mcp: 'mcp',
  // 监督面：心跳窗口过了还没活，先接回同一会话；接不回来才让人看见。
  supervisor: 'supervisor',
})

// 「这一步为什么停住」只有这几个理由；每一个的措辞在 server/crew/blocked.js。
// 读别人的副本不是停因（平台停的是那一位成员，接着用其余人的结果走）。
export const BLOCKED_REASON = Object.freeze({
  timeout: 'timeout',
  plan: 'plan',
  setup: 'setup',
  boundary: 'boundary',
  delivery: 'delivery',
  'read-boundary': 'read-boundary',
  // 结果好了，平台却没能把复核发出去（副本坏了、送不出去）：这不是谁在干活，要人看见。
  'review-start': 'review-start',
  // 同一份检查、同样的输出退过一次又跑红：再退一次也不会变，交给人。
  'check-stuck': 'check-stuck',
  // 这一步已经退回三次：重做预算用完，停下来问人。
  'rework-budget': 'rework-budget',
  // 契约缺口/例子打架改了三版还没收口：再改一版也不会变，停下来问人。
  'contract-budget': 'contract-budget',
  // 这一步已经通过，但这一轮收不了口（还有交接没合上、契约还有要求没判定）。
  // 停在“等人签收”上没有动作可点；落成停因，让人看到能处理的那一句。
  completion: 'completion',
  // 交付没能提交成候选（工作副本的 git 写不进去）：没有可复核的那一份。
  unfixed: 'unfixed',
  // 验收过了，但交付的检查在改动前也通过，绑不住这次改动：平台没有能自动接手的人。
  'proof-weak': 'proof-weak',
  // 平台要过一次补交，执行官这一回合收了但没交回证明：补交机会用完，让人看见。
  'proof-supplement': 'proof-supplement',
  // 收口这一拍缺平台事实：发不出去，停成一张卡，不留在“进行中”里空转。
  facts: 'facts',
})

export const PLANNER_DECISION_KIND = Object.freeze({
  rework: 'rework',
  human: 'human',
})

export const ISSUE_STATE = Object.freeze({
  todo: 'todo',
  in_progress: 'in_progress',
  done: 'done',
  blocked: 'blocked',
})

// 可枚举的总目录：测试和排查都从这里看，不再靠搜字符串。
export const STATE_GROUPS = Object.freeze({
  roomState: ROOM_STATE,
  roomStatus: ROOM_STATUS,
  roundStatus: ROUND_STATUS,
  roundEvent: ROUND_EVENT,
  goalStatus: GOAL_STATUS,
  stageState: STAGE_STATE,
  stageStatus: STAGE_STATUS,
  chatPhase: CHAT_PHASE,
  chatEvent: CHAT_EVENT,
  chatStatus: CHAT_STATUS,
  workItemStatus: WORK_ITEM_STATUS,
  approvalState: APPROVAL_STATE,
  reviewState: REVIEW_STATE,
  memoryStatus: MEMORY_STATUS,
  pauseReason: PAUSE_REASON,
  blockedReason: BLOCKED_REASON,
  plannerDecisionKind: PLANNER_DECISION_KIND,
  issueState: ISSUE_STATE,
})
