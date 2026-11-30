import { normalizeJudgment } from '../../../../../shared/judgment.js'
import { STAGE_STATE } from '../../../../../shared/states.js'

export const isWorkStage = stage => stage.kind === 'deliverable'

export const activeStageReadOnly = room => (
  room?.stages?.find(stage => stage.state === STAGE_STATE.active)?.readOnly === true
)

export const deliverableStageIndex = room => {
  const active = room.stages.findIndex(stage => stage.state === STAGE_STATE.active && isWorkStage(stage))
  if (active >= 0) return active
  const pending = room.stages.findIndex(stage => stage.state === STAGE_STATE.pending && isWorkStage(stage))
  if (pending >= 0) return pending
  const first = room.stages.findIndex(stage => isWorkStage(stage))
  return first >= 0 ? first : 0
}

export const memberForRef = (room, ref) => {
  if (typeof ref !== 'string' || ref === '') return null
  for (const member of room?.members ?? []) {
    if (member?.body?.ref === ref) return member.id
  }
  return null
}

export const parsePlannerDecision = reply => {
  const judgment = normalizeJudgment({ type: 'planner', text: reply })
  return { kind: judgment.decision, note: judgment.reason }
}

export const tail = (text, limit) => {
  const value = String(text ?? '')
  return value.length > limit ? `…\n${value.slice(-limit)}` : value
}

// 三个窗口都量沉默，不量墙上时间：成员还在屋里动（工具活动、说话）就按最后一次动静重新起算，
// 真静满一个窗口才算没有进展。单个成员先到期，阶段截止仍留作整步兜底；两者不能反过来。
export const PARALLEL_TIMEOUT = 15 * 60_000
export const ASSIGNMENT_LEASE = 8 * 60_000
export const REVIEW_TIMEOUT = 10 * 60_000
// 证据落地到复核真正开始之间的等待上限：超过它才算“复核没有开始”。
export const REVIEW_START_TIMEOUT = 60_000
export const REVIEW_REMINDER = 2 * 60_000

// 结果和边界都从这个回合真正干活的成员副本里取，不能拿房间的集成目录顶替。
// 写边界（交回时）和看门人（回合中）读同一份，避免两处各写一个“谁在哪”。
export const repoPathOf = (room, memberId) => {
  const memberPath = typeof memberId === 'string' ? room?.worktrees?.[memberId] : null
  if (typeof memberPath === 'string' && memberPath !== '') return memberPath
  return typeof room?.repoPath === 'string' && room.repoPath !== '' ? room.repoPath : null
}
