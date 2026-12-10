// 一回合的“命运”只在这里判断：迟到、暂停、补交提醒、停止、空回合，还是交给结果管线。
// 纯函数：不读 store、不发消息、不持有端口；顺序就是下面 RULES 的顺序。
// 规划师分支和复核判定仍是独立域，入口在处理完它们之后才进来。
import { closureToolsOf } from '../../../../../shared/turn-receipt.js'
import {
  isClosedAssignment,
  isOpenAssignment,
  isSubmittedAssignment,
} from '../../../assignments.js'
import { decideEmptyTurn, decideStaleTurn, decideStoppedTurn } from './turn-capture-decision.js'

const staleRule = context => {
  const stale = decideStaleTurn({
    room: context.room,
    role: context.role,
    memberId: context.memberId,
    startedAt: context.startedAt,
    stageActivatedAt: context.stageActivatedAt,
    assignmentSentAt: context.assignment !== null && Number.isFinite(context.assignment.sentAt)
      ? context.assignment.sentAt
      : null,
    assignmentSubmitted: context.assignment !== null && isSubmittedAssignment(context.assignment),
    assignmentClosed: context.assignment !== null && isClosedAssignment(context.assignment),
    stopReason: context.stopReason ?? '',
    supplementRequested: context.supplementRequested === true,
  })
  return stale.stale ? { outcome: 'stale', stale } : null
}

// 这一回合该用哪个工具收口：按交接的用途选，不按角色的第一个工具猜。
// 规划师的决策回合要交 submit_decision / amend_acceptance，不是 submit_plan。
const closureToolOf = context => {
  const reason = context.assignment?.reason ?? ''
  if (reason === 'decision') return 'submit_decision'
  if (reason === 'review') return 'submit_verdict'
  return closureToolsOf(context.roleKind ?? context.role)[0] ?? 'submit_work'
}

const stoppedRule = context => {
  // 回合正常结束、回执说闭环工具没交：和“没跑完”一样处理——先提醒，再收口。
  const stopReason = context.closureMissing === true && (context.stopReason === '' || context.stopReason === 'completed')
    ? 'incomplete'
    : context.stopReason
  if (stopReason === '' || stopReason === 'completed') return null
  // 复核有自己的判定催办，不在这里重复。
  if (context.assignment?.reason === 'review') return null
  const assignment = context.assignment
  const closureTool = closureToolOf(context)
  const stop = decideStoppedTurn({
    room: context.room,
    stopReason,
    memberId: context.memberId,
    closureTool,
    pausedByUser: context.pausedByUser === true,
    hasAssignment: assignment !== null,
    assignmentClosed: assignment !== null && isClosedAssignment(assignment),
    assignmentOpen: assignment !== null && isOpenAssignment(assignment),
    assignmentSubmitted: assignment !== null && isSubmittedAssignment(assignment),
    assignmentReason: assignment?.reason ?? '',
    nudgedSinceSubmit: context.nudgedSinceSubmit === true,
    sendAvailable: context.sendAvailable === true,
  })
  const outcome = stop.action === 'paused'
    ? 'paused'
    : stop.action === 'nudge' ? 'nudge' : 'stopped'
  return { outcome, stop }
}

const emptyRule = context => {
  const empty = decideEmptyTurn({
    toolCalls: context.toolCalls ?? 0,
    reply: context.reply ?? '',
    pendingForMember: context.pendingForMember === true,
  })
  if (empty.action === 'capture') return null
  return {
    outcome: empty.action === 'drop-pending' ? 'empty-dropped' : 'empty',
    empty,
  }
}

// 顺序有语义：迟到优先于停止/空回合；停止优先于空回合。第一条命中的规则生效。
const RULES = [staleRule, stoppedRule, emptyRule]

export const reduceTurnFate = (context = {}) => {
  for (const rule of RULES) {
    const result = rule(context)
    if (result !== null) return result
  }
  return { outcome: 'captured' }
}
