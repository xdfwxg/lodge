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

const stoppedRule = context => {
  if (context.stopReason === '' || context.stopReason === 'completed') return null
  const assignment = context.assignment
  const closureTool = closureToolsOf(context.roleKind ?? context.role)[0] ?? 'submit_work'
  const stop = decideStoppedTurn({
    room: context.room,
    stopReason: context.stopReason,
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
