import { COMMAND_BY, commandRefusal } from '../../../../shared/studio-commands.js'

// 转移门：四类入口（HTTP 动作、gate 工具、持久队列、回合捕获/监督面）共用同一张
// “动作 × 状态”表。表本身在 shared/studio-commands.js，这里只把入口的动作名翻成命令：
// 允许、拒绝带原因、或者“现在不行，等人/等暂停结束再来”。
export const ROUND_ACTION_COMMAND = Object.freeze({
  'plan.submit': 'submit_plan',
  'work.submit': 'submit_work',
  'verdict.submit': 'submit_verdict',
  'review.request': 'request_review',
  'review.verify': 'verify',
  dispatch: 'dispatch',
  'stage.accept': 'accept',
  'stage.rework': 'rework',
  'stage.retry': 'retry',
  'stage.rewind': 'rewind',
  'round.start': 'start_round',
  'round.stop': 'stop_round',
  'round.resume': 'resume_round',
  'round.reject': 'reject_plan',
  'round.fail': 'fail_round',
  'round.supersede': 'supersede_round',
  'decision.ask': 'ask_decision',
  'question.ask': 'ask_question',
  'decision.answer': 'answer_decision',
  'question.answer': 'answer_question',
  'contract.approve': 'approve_contract',
  'acceptance.amend': 'amend_acceptance',
  'planner.decide': 'submit_decision',
  'scope.request': 'request_scope',
  'merge.resolve': 'resolve_merge',
  'round.interrupt': 'interrupt',
})

export const roundGateOf = ({
  room,
  action,
  stageIndex = null,
  roundId = null,
  by = COMMAND_BY.YOU,
  params = {},
} = {}) => {
  const command = ROUND_ACTION_COMMAND[action]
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
