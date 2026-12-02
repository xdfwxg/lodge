// 时间的唯一真相：每一刻只有一个窗口有资格判停。
// 第一层（回合活着）：基座的无输出 / 无进展 / 工具沉默 / 墙上保险丝；
// 第二层（回合结束）：派单宽限、复核提醒与截止；
// 第三层（外层）：阶段截止。改数字只改这里，产品与基座都读同一份语义。
export const TIME_WINDOWS = Object.freeze({
  turn: Object.freeze({
    idleMs: 2 * 60_000,
    toolMs: 2 * 60_000,
    wallMs: 30 * 60_000,
    verifierWallMs: 5 * 60_000,
    calls: 1000,
    verifierCalls: 40,
  }),
  // 只认工具调用、提交、出网：模型纯思考不算进展，避免 5 分钟空转。
  progress: Object.freeze({
    verifierMs: 90_000,
    executorMs: 2 * 60_000,
  }),
  review: Object.freeze({
    reminderMs: 2 * 60_000,
    startMs: 60_000,
    timeoutMs: 10 * 60_000,
    noProgressMs: 90_000,
  }),
  dispatch: Object.freeze({
    lostMs: 2 * 60_000,
    graceMs: 60_000,
    leaseMs: 8 * 60_000,
  }),
  stage: Object.freeze({
    deadlineMs: 15 * 60_000,
  }),
  selfCheck: Object.freeze({
    timeoutMs: 12_000,
  }),
})
