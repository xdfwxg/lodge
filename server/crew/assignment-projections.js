import { closeReasonOf, isClosedAssignment, isOpenAssignment, isWorkAssignment } from './assignments.js'

// 派发状态和阶段任务都是 Assignment 的投影，不写回房间。
export const dispatchFrom = (assignments, stageIndex) => {
  const list = (assignments ?? []).filter(item => item.stageIndex === stageIndex && isWorkAssignment(item))
  if (list.length === 0) return null
  const latestByMember = new Map()
  for (const item of list) latestByMember.set(item.toMemberId, item)
  const items = [...latestByMember.values()]
  const workers = items.map(item => item.toMemberId)
  // 没送到的交接没人会回报：它不算“还在等”。同一条交接之后重发成功（sentAt 有了），
  // 才重新算等待；否则并行派发里一个成员送不到，其余人的合并永远等不齐。
  const undelivered = item => item?.deliveryFailedAt != null && item?.sentAt == null
  const pending = items
    .filter(item => isOpenAssignment(item) && !undelivered(item))
    .map(item => item.toMemberId)
  const failed = items
    .filter(item => closeReasonOf(item) === 'failed' || undelivered(item))
    .map(item => item.toMemberId)
  const first = items[0]
  return {
    stage: stageIndex,
    workers,
    pending,
    failed,
    base: first?.context?.base ?? null,
    startedAt: Math.min(...items.map(item => item.createdAt)),
  }
}

// “这一步卡住了”落在消息上：回合没交回/没产出后系统写的那条消息带着 stage。
// 只认这次派发之后的消息；返工派了新活，旧的卡住消息就过期。
export const stalledAtOf = (messages, stageIndex, since = 0) => {
  const found = [...(messages ?? [])].reverse().find(message => (
    message?.meta?.stall?.stage === stageIndex && Number(message.ts ?? 0) >= since
  ))
  return found === undefined ? null : Number(found.ts)
}

// 超时也是消息事实：单成员超时写一条带 stage 的系统消息；整阶段超时写 room.blocked。
export const timedOutAtOf = (messages, stageIndex, since = 0) => {
  const found = [...(messages ?? [])].reverse().find(message => (
    message?.meta?.timeout?.stage === stageIndex && Number(message.ts ?? 0) >= since
  ))
  return found === undefined ? null : Number(found.ts)
}

export const dispatchOf = (store, roomId, stageIndex) => {
  const dispatch = dispatchFrom(store.readAssignments(roomId, { stage: stageIndex, limit: 500 }), stageIndex)
  if (dispatch === null) return null
  const messages = store.readMessages(roomId)
  const blocked = store.readRoom(roomId)?.blocked
  const stalled = stalledAtOf(messages, stageIndex, dispatch.startedAt) !== null
  const timedOut = timedOutAtOf(messages, stageIndex, dispatch.startedAt) !== null ||
    (blocked?.stage === stageIndex && blocked?.reason === 'timeout')
  return { ...dispatch, stalled, timedOut }
}

const taskStatusOf = assignment => {
  if (isClosedAssignment(assignment)) return ['failed', 'cancelled'].includes(closeReasonOf(assignment)) ? 'failed' : 'reported'
  if (assignment?.submittedAt) return 'reported'
  return 'working'
}

export const tasksFrom = (assignments, stageIndex, memberNameOf = id => id) => {
  const latestByMember = new Map()
  for (const assignment of (assignments ?? []).filter(item => item.stageIndex === stageIndex && isWorkAssignment(item))) {
    latestByMember.set(assignment.toMemberId, assignment)
  }
  return [...latestByMember.values()].map(assignment => ({
    id: assignment.id,
    assignmentId: assignment.id,
    title: memberNameOf(assignment.toMemberId),
    owner: assignment.toMemberId,
    status: taskStatusOf(assignment),
    evidenceRef: assignment.evidenceIds?.[0] ?? null,
  }))
}
