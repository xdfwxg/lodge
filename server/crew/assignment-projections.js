import { closeReasonOf, isClosedAssignment, isOpenAssignment, isWorkAssignment } from './assignments.js'

// 派发状态和阶段任务都是 Assignment 的投影，不写回房间。
export const dispatchFrom = (assignments, stageIndex) => {
  const list = (assignments ?? []).filter(item => item.stageIndex === stageIndex && isWorkAssignment(item))
  if (list.length === 0) return null
  const latestByMember = new Map()
  for (const item of list) latestByMember.set(item.toMemberId, item)
  const items = [...latestByMember.values()]
  const workers = items.map(item => item.toMemberId)
  const pending = items
    .filter(isOpenAssignment)
    .map(item => item.toMemberId)
  const failed = items
    .filter(item => closeReasonOf(item) === 'failed')
    .map(item => item.toMemberId)
  const first = items[0]
  return {
    stage: stageIndex,
    workers,
    pending,
    failed,
    base: first?.context?.base ?? null,
    startedAt: Math.min(...items.map(item => item.createdAt)),
    timedOut: items.some(item => item.timedOutAt != null),
    integrated: items.every(item => item.integratedAt != null),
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

export const dispatchOf = (store, roomId, stageIndex) => {
  const dispatch = dispatchFrom(store.readAssignments(roomId, { stage: stageIndex, limit: 500 }), stageIndex)
  if (dispatch === null) return null
  const stalled = stalledAtOf(store.readMessages(roomId), stageIndex, dispatch.startedAt) !== null
  return { ...dispatch, stalled }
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
