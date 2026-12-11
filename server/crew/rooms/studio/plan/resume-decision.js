import { PLANNER_DECISION_KIND, REVIEW_STATE, ROOM_STATE, ROUND_STATUS, STAGE_STATE } from '../../../../../shared/states.js'
import { hasLaterWorkStage } from '../acceptance/review-policy.js'

// 重启/继续时先判断这一步该做什么：补收口、补派、续接、整合、复核对账还是重新开阶段。
// 真正发消息、写交接、叫醒成员由 runtime/resume 执行。
export const decideResume = ({
  room,
  workers = [],
  messages = [],
  evidence = [],
  dispatch = null,
  openAssignments = [],
  reviewOutcome = null,
  stageIndex = -1,
  stage = null,
} = {}) => {
  if (room?.live !== true || room.state !== ROOM_STATE.active) return { action: 'none' }
  if (Array.isArray(room.busyMembers) && room.busyMembers.length > 0) return { action: 'none' }
  if (workers.length === 0) return { action: 'none' }

  if (stageIndex < 0) {
    const allPassed = Array.isArray(room.stages) && room.stages.length > 0 &&
      room.stages.every(item => item.state === STAGE_STATE.passed)
    if (allPassed && room.workRound?.status === ROUND_STATUS.active) return { action: 'complete' }
    return { action: 'none' }
  }
  if (stage?.kind !== 'deliverable') return { action: 'none' }
  if (room.lastPlannerDecision?.stage === stageIndex && room.lastPlannerDecision?.kind === PLANNER_DECISION_KIND.human) {
    return { action: 'none' }
  }

  const reported = new Set(evidence
    .filter(message => message.meta?.kind === 'turn')
    .map(message => message.authorId))
  if (dispatch?.stage === stageIndex) {
    if (dispatch.stalled === true) return { action: 'none' }
    const missing = openAssignments.filter(item => !reported.has(item.toMemberId))
    if (missing.length > 0) {
      return {
        action: 'assignments',
        items: missing.map(item => ({
          id: item.id,
          memberId: item.toMemberId,
          fromMemberId: item.fromMemberId ?? null,
          reason: item.reason,
          prompt: typeof item.brief?.prompt === 'string' ? item.brief.prompt : '',
          // 派发时这一拍看的是哪一版契约；续接据此判断旧提示词是否过期。
          contractRevision: Number.isInteger(item.context?.contractRevision) ? item.context.contractRevision : null,
          // 并行派发时这一条交接只负责这一组条款：重渲染时要找回同一个工作包。
          clauseIds: Array.isArray(item.context?.clauseIds) ? item.context.clauseIds : [],
          // 返工包只带还开着的要求：续接重渲染时保持同一份范围。
          focusClauseIds: Array.isArray(item.context?.focusClauseIds) ? item.context.focusClauseIds : [],
          resumedAt: item.resumedAt ?? null,
          acted: messages.some(message => (
            message.kind === 'activity' &&
            message.authorId === item.toMemberId &&
            (message.ts ?? 0) >= (item.sentAt ?? 0)
          )),
        })),
      }
    }
    const failed = [...new Set([
      ...(dispatch.failed ?? []),
      ...(dispatch.workers ?? []).filter(worker => !reported.has(worker)),
    ])]
    const ready = (dispatch.workers ?? []).filter(worker => reported.has(worker) && !failed.includes(worker))
    if (ready.length === 0) return { action: 'stalled' }
    return {
      action: 'integrate',
      workers: ready,
      failed,
      base: dispatch.base ?? null,
      turnId: evidence.filter(message => message.meta?.kind === 'turn').at(-1)?.meta?.turnId ?? '',
    }
  }

  const latestTurn = [...evidence].reverse().find(message => message.meta?.kind === 'turn')
  const latestResult = [...evidence].reverse().find(message => message.meta?.kind === 'result')
  if (latestResult !== undefined) {
    if (reviewOutcome?.state === REVIEW_STATE.pending) return { action: 'review' }
    if (reviewOutcome?.state === REVIEW_STATE.pass) {
      return hasLaterWorkStage(room, stageIndex) ? { action: 'none' } : { action: 'confirm' }
    }
    return { action: 'none' }
  }
  if (latestTurn !== undefined) {
    // 续接也要认回这一回合的身份：是谁交的、哪份交接、带着什么边界和证明。
    // 丢了成员身份会把结果记到房间集成分支上，属主、写边界和证据全都错位。
    return {
      action: 'mark-result',
      turnId: typeof latestTurn.meta?.turnId === 'string' ? latestTurn.meta.turnId : '',
      text: latestTurn.text ?? '',
      memberId: typeof latestTurn.authorId === 'string' ? latestTurn.authorId : '',
      grant: latestTurn.meta?.grant ?? null,
      assignmentId: typeof latestTurn.meta?.workItemId === 'string' ? latestTurn.meta.workItemId : null,
      submission: latestTurn.meta?.proofSubmission ?? null,
    }
  }
  if (dispatch?.stage === stageIndex && (dispatch.stalled === true || dispatch.timedOut === true)) {
    return { action: 'none' }
  }
  return { action: 'start-stage' }
}
