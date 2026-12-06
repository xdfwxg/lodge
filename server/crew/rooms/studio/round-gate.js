import { COMMAND_ACTIONS, COMMAND_BY, commandRefusal } from '../../../../shared/studio-commands.js'

// 转移门：四类入口（HTTP 动作、gate 工具、持久队列、回合捕获/监督面）共用同一张
// “动作 × 状态”表。动作名写在命令行里，这里只查表：允许、拒绝带原因，
// 或者“现在不行，等人/等暂停结束再来”。
export const roundGateOf = ({
  room,
  action,
  stageIndex = null,
  roundId = null,
  by = COMMAND_BY.YOU,
  params = {},
} = {}) => {
  const command = COMMAND_ACTIONS[action]
  if (command === undefined) return { ok: false, code: 'invalid', reason: 'unknown-action', text: `没有这个动作：${action}` }
  const refusal = commandRefusal({ command, room, by, stageIndex, roundId, params })
  if (refusal === null) return { ok: true }
  return {
    ok: false,
    code: refusal.code,
    reason: refusal.reason,
    text: refusal.text,
    ...(refusal.wait === true ? { wait: true } : {}),
  }
}

// 持久队列的两种处理：过期的动作丢弃（不是失败重试）；房间在等人/暂停时推迟。
// 原因名保持稳定，调度器和测试都按它说话。
const DROP_REASON = Object.freeze({
  round: 'round-closed',
  'round-changed': 'round-changed',
  state: 'stage-not-active',
  kind: 'no-stage',
  missing: 'no-stage',
})

export const queueGateOf = ({ room, event } = {}) => {
  if (room === null || room === undefined) return { drop: 'no-room' }
  const kind = event?.kind
  const action = kind === 'studio.dispatch' ? 'dispatch' : kind === 'studio.review' ? 'review.request' : null
  if (action === null) return null
  const gate = roundGateOf({
    room,
    action,
    stageIndex: event?.payload?.stageIndex,
    roundId: event?.roundId,
    by: COMMAND_BY.SYSTEM,
  })
  if (gate.ok === true) return null
  if (gate.wait === true) return { defer: gate.reason }
  return { drop: DROP_REASON[gate.reason] ?? 'stage-not-active' }
}
