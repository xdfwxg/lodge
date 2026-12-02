import * as log from './log.js'
import { randomUUID } from 'node:crypto'
import { ASSIGNMENT_STATUS, ASSIGNMENT_STATUSES, ASSIGNMENT_TRANSITIONS } from '../../shared/states.js'

// Assignment 是房间内的一次交接：谁把什么交给谁，交付证据是什么。
// Member 是长期身份；Assignment 只引用 memberId 或子房 id，不复制成员属性。
const WORK_REASONS = Object.freeze(['dispatch', 'rework', 'retry'])

const canTransition = (from, to) => (
  from === to || (ASSIGNMENT_TRANSITIONS[from] ?? []).includes(to)
)

export const isWorkAssignment = assignment => WORK_REASONS.includes(assignment?.reason)

// 交接的阶段从事实推：没发/发了没交 → open；交了没判 → submitted；判了 → closed。
export const assignmentPhaseOf = assignment => {
  if (assignment?.closedAt) return 'closed'
  if (assignment?.submittedAt) return 'submitted'
  return 'open'
}
export const isOpenAssignment = assignment => assignmentPhaseOf(assignment) === 'open'
export const isSubmittedAssignment = assignment => assignmentPhaseOf(assignment) === 'submitted'
export const isClosedAssignment = assignment => assignmentPhaseOf(assignment) === 'closed'
export const closeReasonOf = assignment => (
  assignment?.closedAt ? (assignment.closeReason ?? ASSIGNMENT_STATUS.failed) : null
)

const now = () => Date.now()

const assertTarget = ({ store, roomId, toMemberId, toRoomId }) => {
  if (typeof toMemberId !== 'string' || toMemberId === '') throw new Error('交接需要一个接收成员')
  if (typeof toRoomId === 'string' && toRoomId !== '') throw new Error('成员交接不能指向房间')
  const room = store.readRoom?.(roomId) ?? null
  const members = Array.isArray(room?.members) ? room.members : []
  if (members.length > 0 && !members.some(member => member.id === toMemberId)) {
    throw new Error(`接收成员不在房间里：${toMemberId}`)
  }
}

const nextAttempt = (store, roomId, stageIndex, toMemberId) => {
  if (typeof toMemberId !== 'string' || toMemberId === '') return 1
  const prior = assignmentsForStage(store, roomId, stageIndex)
    .filter(item => isWorkAssignment(item) && item.toMemberId === toMemberId)
  return prior.reduce((max, item) => Math.max(max, Number(item.attempt) || 0), 0) + 1
}

export const createAssignment = ({
  store,
  roomId,
  stageIndex,
  fromMemberId,
  toMemberId = null,
  toRoomId = null,
  reason = 'dispatch',
  brief = {},
  parentAssignmentId = null,
  context = {},
  status = ASSIGNMENT_STATUS.created,
  evidenceIds = [],
  id = null,
  attempt = null,
}) => {
  // 同一个 id 永远对应同一次交接：存在就返回原记录，不覆盖证据和结果。
  if (id !== null) {
    const existing = store.readAssignment(id)
    if (existing !== null) {
      if (existing.roomId !== roomId) throw new Error('交接 id 属于另一个房间')
      return existing
    }
  }
  assertTarget({ store, roomId, reason, toMemberId, toRoomId })
  const at = now()
  return store.writeAssignment({
    id: id ?? `as-${randomUUID()}`,
    roomId,
    stageIndex,
    fromMemberId: fromMemberId ?? null,
    toMemberId,
    toRoomId,
    reason,
    attempt: Number.isInteger(attempt) && attempt > 0 ? attempt : nextAttempt(store, roomId, stageIndex, toMemberId),
    brief,
    status,
    sendId: null,
    messageId: null,
    turnId: null,
    evidenceIds: Array.isArray(evidenceIds) ? evidenceIds : [],
    verdictIds: [],
    candidate: null,
    resultText: '',
    parentAssignmentId,
    context,
    lease: null,
    flags: {},
    createdAt: at,
    sentAt: null,
    submittedAt: null,
    closedAt: null,
    closeReason: null,
    deliveryFailedAt: null,
    finishedAt: null,
    updatedAt: at,
  })
}

const assignmentsForStage = (store, roomId, stageIndex, { limit = 500 } = {}) => (
  store.readAssignments(roomId, { stage: stageIndex, limit })
)

export const activeDispatchAssignments = (store, roomId, stageIndex) => (
  assignmentsForStage(store, roomId, stageIndex).filter(isWorkAssignment)
)

export const assignmentForTurn = (store, roomId, stageIndex, memberId, turnId, startedAt = null) => {
  const list = activeDispatchAssignments(store, roomId, stageIndex)
    .filter(item => item.toMemberId === memberId)
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
  const matched = list.find(item => turnId !== undefined && item.turnId === turnId)
  if (matched !== undefined) return matched
  // 迟到回合按“开始时哪次交接在场”归因；拿不到开始时间才退回唯一一条未收口交接。
  if (Number.isFinite(startedAt)) {
    const active = list
      .filter(item => Number.isFinite(item.sentAt) && item.sentAt <= startedAt)
      .filter(item => !Number.isFinite(item.finishedAt) || startedAt <= item.finishedAt)
      .sort((a, b) => (b.sentAt ?? 0) - (a.sentAt ?? 0))
    if (active.length > 0) return active[0]
  }
  const open = list.filter(item => (
    isOpenAssignment(item) &&
    item.sentAt != null &&
    (item.turnId === undefined || item.turnId === null)
  ))
  return open.length === 1 ? open[0] : null
}

export const latestDispatchAssignment = (store, roomId, stageIndex, memberId = null) => (
  assignmentsForStage(store, roomId, stageIndex)
    .filter(isWorkAssignment)
    .filter(item => memberId === null || item.toMemberId === memberId)
    .at(-1)
    ?? null
)

export const updateAssignment = (store, id, patch) => {
  // 状态只走 transitionAssignment；这个口子只改 flags、brief、context 之类的附带字段。
  if (Object.prototype.hasOwnProperty.call(patch, 'status')) {
    throw new Error('assignment status must go through transitionAssignment')
  }
  return store.updateAssignment(id, assignment => {
    Object.assign(assignment, patch)
    return true
  })
}

// 事实是真相：发送、交回、关闭各自只写一次；submittedAt 是“最近一次交回”，
// 关闭后不再接受新事实。status 暂时由事实派生，供旧读者过渡；阶段 2 结尾删除。
export const statusOfAssignmentFacts = assignment => {
  if (assignment?.closedAt) return assignment.closeReason ?? ASSIGNMENT_STATUS.failed
  if (assignment?.submittedAt) return ASSIGNMENT_STATUS.reported
  if (assignment?.sentAt) return ASSIGNMENT_STATUS.sent
  if (assignment?.deliveryFailedAt) return ASSIGNMENT_STATUS.failed
  return ASSIGNMENT_STATUS.created
}

const applyFact = (assignment, fact = {}) => {
  if (fact.sentAt !== undefined) {
    if (assignment.closedAt) return false
    if (!assignment.sentAt) assignment.sentAt = fact.sentAt
    // 重发成功就是重新开始等这一拍：上次的送达失败和收口时间不再成立。
    assignment.finishedAt = null
    assignment.deliveryFailed = false
  }
  if (fact.deliveryFailedAt !== undefined) {
    if (!assignment.deliveryFailedAt) assignment.deliveryFailedAt = fact.deliveryFailedAt
  }
  if (fact.submittedAt !== undefined) {
    if (assignment.closedAt) return false
    assignment.submittedAt = fact.submittedAt
    assignment.lease = null
  }
  if (fact.closedAt !== undefined) {
    if (assignment.closedAt) {
      // 旧的 rejected → failed 只是给关闭原因改名，不重开这一拍。
      if (assignment.closeReason === ASSIGNMENT_STATUS.rejected && fact.closeReason === ASSIGNMENT_STATUS.failed) {
        assignment.closeReason = ASSIGNMENT_STATUS.failed
        return true
      }
      return assignment.closedAt === fact.closedAt
    }
    assignment.closedAt = fact.closedAt
    assignment.closeReason = fact.closeReason ?? ASSIGNMENT_STATUS.failed
    assignment.finishedAt = fact.closedAt
    assignment.lease = null
  }
  return true
}

const emitAssignmentEvent = (store, updated, from, to) => {
  if (updated === null || to === null || typeof store.appendEvent !== 'function') return
  try {
    store.appendEvent(updated.roomId, `assignment.${to}`, {
      assignmentId: updated.id,
      roundId: updated.workRoundId ?? null,
      stage: updated.stageIndex ?? 0,
      from,
      to,
      ...(updated.toMemberId === undefined ? {} : { memberId: updated.toMemberId }),
      ...(updated.reason === undefined ? {} : { reason: updated.reason }),
      ...(updated.turnId === undefined ? {} : { turnId: updated.turnId }),
      ...(updated.messageId === undefined ? {} : { messageId: updated.messageId }),
    })
  } catch (error) {
    log.warn(`[lodge] assignment event failed: ${error?.message ?? error}`)
  }
}

// 新写点只记事实；status 由事实派生。返回 null 表示这一笔与已有事实冲突。
export const recordFact = (store, id, fact = {}, patch = {}) => {
  if (Object.prototype.hasOwnProperty.call(patch, 'status')) {
    throw new Error('assignment status must not be written directly')
  }
  let from = null
  let to = null
  const updated = store.updateAssignment(id, assignment => {
    from = assignment.status ?? null
    Object.assign(assignment, patch)
    if (!applyFact(assignment, fact)) return false
    assignment.status = statusOfAssignmentFacts(assignment)
    to = assignment.status
    return true
  })
  emitAssignmentEvent(store, updated, from, to)
  return updated
}

// 写点的语义入口：发送、交回、关闭、送达失败各说各的事，不碰状态字符串。
export const markSent = (store, id, patch = {}) => recordFact(store, id, { sentAt: patch.sentAt ?? now() }, patch)
export const markSubmitted = (store, id, patch = {}) => recordFact(store, id, { submittedAt: now() }, patch)
export const markDeliveryFailed = (store, id, patch = {}) => (
  recordFact(store, id, { deliveryFailedAt: now() }, { ...patch, deliveryFailed: true })
)
export const closeAssignment = (store, id, closeReason, patch = {}) => (
  recordFact(store, id, { closedAt: now(), closeReason }, patch)
)

// 旧写点的过渡适配：把状态翻译成事实。阶段 2 迁移完写点后删除。
export const transitionAssignment = (store, id, status, patch = {}) => {
  if (!ASSIGNMENT_STATUSES.has(status)) return null
  const at = now()
  let from = null
  let to = null
  const updated = store.updateAssignment(id, assignment => {
    from = assignment.status ?? null
    if (!canTransition(from, status)) return false
    // failed → sent 只属于“送达失败”的那一拍；工作失败不能借这个口子回到进行中。
    if (from === ASSIGNMENT_STATUS.failed && status === ASSIGNMENT_STATUS.sent && assignment.deliveryFailed !== true) return false
    Object.assign(assignment, patch)
    const fact = status === ASSIGNMENT_STATUS.sent
      ? { sentAt: patch.sentAt ?? at }
      : status === ASSIGNMENT_STATUS.reported
        ? { submittedAt: at }
        : status === ASSIGNMENT_STATUS.failed && patch.deliveryFailed === true
          ? { deliveryFailedAt: at }
          : status === ASSIGNMENT_STATUS.working || status === ASSIGNMENT_STATUS.reviewing
            ? null
            : { closedAt: at, closeReason: status }
    if (fact !== null && !applyFact(assignment, fact)) return false
    assignment.status = fact === null ? status : statusOfAssignmentFacts(assignment)
    to = assignment.status
    return true
  })
  emitAssignmentEvent(store, updated, from, to)
  return updated
}
