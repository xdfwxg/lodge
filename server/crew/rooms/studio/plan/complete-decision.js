import { join } from 'node:path'
import { persistenceKind } from '../../../service-policy.js'
import { ROUND_STATUS, STAGE_STATE } from '../../../../../shared/states.js'
import { isClosedAssignment } from '../../../assignments.js'

// 收口只回答两件事：这一步能不能收、收口要产生哪些效果。
// 这里不读库、不写文件、不发消息；runtime 按返回的 effect 列表执行。
const openOf = assignments => (assignments ?? []).filter(assignment => !isClosedAssignment(assignment))

const stagePassed = (room, assignment) => room.stages?.[assignment.stageIndex]?.state === STAGE_STATE.passed

const message = (text, meta = null) => ({ kind: 'system', text, ...(meta === null ? {} : { meta }) })

const conclusionOf = room => ({
  kind: 'conclusion',
  authorId: 'system',
  text: `已交付：${room.goal}`,
  meta: { stages: room.stages.length, roundId: room.workRound?.id ?? null },
})

// 第一次判断：能否收口，哪些交接要先关，哪些消息要先写。
export const decideComplete = ({
  room,
  assignments = [],
  messages = [],
  capabilities = null,
  roomRoot = '',
  completedAt = 0,
} = {}) => {
  const round = room?.workRound ?? null
  if (round?.status === ROUND_STATUS.completed) return { action: 'return' }
  if (round === null) {
    return { action: 'blocked', closeAssignments: [], messages: [message('这一轮没有轮次记录，先停下了。')] }
  }

  const open = openOf(assignments)
  const closeAssignments = []
  for (const summary of open.filter(assignment => assignment.reason === 'summary')) {
    closeAssignments.push({ id: summary.id, reason: 'passed' })
  }
  for (const stale of open.filter(assignment => assignment.reason !== 'summary' && stagePassed(room, assignment))) {
    closeAssignments.push({ id: stale.id, reason: 'passed' })
  }
  const remaining = open.filter(assignment => (
    assignment.reason !== 'summary' &&
    !stagePassed(room, assignment) &&
    !closeAssignments.some(item => item.id === assignment.id)
  ))
  if (remaining.length > 0) {
    return {
      action: 'blocked',
      closeAssignments,
      messages: [message('还有交接没有收口，这一轮先不能结束。')],
    }
  }

  const startedAt = Number.isFinite(round.stages?.[0]?.activatedAt) ? round.stages[0].activatedAt : null
  const alreadyConcluded = messages.some(item => (
    item.kind === 'conclusion' &&
    (item.meta?.roundId === round.id ||
      (startedAt !== null && typeof item.ts === 'number' && item.ts >= startedAt))
  ))
  const conclusion = alreadyConcluded ? null : conclusionOf(room)

  if (room.demo === true) {
    return {
      action: 'demo',
      closeAssignments,
      conclusion,
      events: alreadyConcluded ? [] : [{ type: 'room.conclusion', payload: { stages: room.stages.length } }],
      messages: [message('示例房间 · 不写结论文件，也不生成版本记录')],
    }
  }

  const delivered = messages.flatMap(item => [
    ...(item.meta?.artifacts ?? []).map(artifact => artifact.path).filter(Boolean),
    ...(item.meta?.changedFiles ?? []).map(file => join(roomRoot, file)),
  ])
  const persistence = capabilities === null ? 'unavailable' : persistenceKind(capabilities)
  return {
    action: 'finish',
    closeAssignments,
    conclusion,
    alreadyConcluded,
    persistence,
    delivered,
    round,
    completedAt,
  }
}

// 第二次判断：持久化结果回来之后，收口的消息、事件和 patch 长什么样。
export const decideFinish = ({
  decision,
  capabilities = null,
  committed = false,
  commitHash = null,
} = {}) => {
  const persistence = decision?.persistence ?? 'unavailable'
  const events = []
  const messages = []
  if (persistence !== 'commit') {
    events.push({
      type: 'room.commit',
      payload: {
        status: persistence === 'archive' ? 'archive' : 'unavailable',
        vcs: capabilities?.vcs ?? 'none',
      },
    })
  } else {
    events.push({ type: 'room.commit', payload: { status: committed ? 'done' : 'failed', vcs: capabilities?.vcs } })
    if (!committed) {
      messages.push(message(
        capabilities?.vcs === 'git'
          ? '版本没能保存，详情在服务端日志'
          : '交付记录没能归档，详见服务端日志',
      ))
    }
  }
  const completedCommit = committed && capabilities?.commit === true ? commitHash : null
  const completion = {
    goal: decision.round.goal,
    stages: (decision.round.stages ?? []).map(stage => ({ title: stage.title, kind: stage.kind, state: stage.state })),
    decisions: (decision.round.decisions ?? []).map(item => item.chosen ?? item.answer ?? '').filter(Boolean),
    constraints: (decision.round.constraints ?? []).slice(0, 6),
    completedAt: decision.completedAt,
    completedCommit,
  }
  return {
    events,
    messages,
    completion,
    message: decision.conclusion,
    finish: {
      roomId: decision.round.roomId ?? null,
      roundId: decision.round.id,
      status: ROUND_STATUS.completed,
      patch: { completedAt: decision.completedAt, completedCommit, completion },
      eventType: 'round.completed',
      eventPayload: { stages: decision.round.stages?.length ?? 0 },
      idempotencyKey: `round-complete:${decision.round.id}`,
    },
  }
}
