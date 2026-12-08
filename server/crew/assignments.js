import * as log from './log.js'
import { randomUUID } from 'node:crypto'

// Assignment 是房间内的一次交接：谁把什么交给谁，交付证据是什么。
// Member 是长期身份；Assignment 只引用 memberId 或子房 id，不复制成员属性。
const WORK_REASONS = Object.freeze(['dispatch', 'rework', 'retry'])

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
  assignment?.closedAt ? (assignment.closeReason ?? 'failed') : null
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
  evidenceIds = [],
  id = null,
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
    brief,
    evidenceIds: Array.isArray(evidenceIds) ? evidenceIds : [],
    parentAssignmentId,
    context,
    createdAt: at,
    sentAt: null,
    submittedAt: null,
    closedAt: null,
    closeReason: null,
    deliveryFailedAt: null,
    updatedAt: at,
  })
}

const assignmentsForStage = (store, roomId, stageIndex, { limit = 500 } = {}) => (
  store.readAssignments(roomId, { stage: stageIndex, limit })
)

export const activeDispatchAssignments = (store, roomId, stageIndex) => (
  assignmentsForStage(store, roomId, stageIndex).filter(isWorkAssignment)
)

// 这位成员此刻真正在做的交接：唯一一条已经开始（sentAt）且未收口的派发；
// 有多条时取最新的那条。回合中的写边界要读它的 repairScope，不能只读工作包。
export const currentDispatchAssignment = (store, roomId, stageIndex, memberId) => (
  activeDispatchAssignments(store, roomId, stageIndex)
    .filter(item => item.toMemberId === memberId && isOpenAssignment(item) && item.sentAt != null)
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))[0] ?? null
)

export const assignmentForTurn = (store, roomId, stageIndex, memberId, claimId = null) => {
  const list = activeDispatchAssignments(store, roomId, stageIndex)
    .filter(item => item.toMemberId === memberId)
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
  // 归属只看这一次回合自己认领的 claim id；迟到回合也认它，不再按时间窗猜。
  if (typeof claimId === 'string' && claimId !== '') {
    const claimed = store.readAssignment(claimId, roomId)
    if (claimed === null || !isWorkAssignment(claimed)) return null
    if (Number(claimed.stageIndex) !== Number(stageIndex) || claimed.toMemberId !== memberId) return null
    return claimed
  }
  // 没认领就交回的回合没有结构身份；只有唯一一条未收口交接时才归给它。
  const open = list.filter(item => isOpenAssignment(item) && item.sentAt != null)
  return open.length === 1 ? open[0] : null
}

export const latestDispatchAssignment = (store, roomId, stageIndex, memberId = null) => (
  assignmentsForStage(store, roomId, stageIndex)
    .filter(isWorkAssignment)
    .filter(item => memberId === null || item.toMemberId === memberId)
    .at(-1)
    ?? null
)

// 派生字段不落库：读的时候从事实算，写回来就有了第二份真相。
const DERIVED_FIELDS = Object.freeze([
  'status', 'state', 'phase', 'turnId', 'stalledAt', 'timedOutAt', 'nudgedAt', 'integratedAt', 'dead',
])
const assertFactPatch = patch => {
  const derived = DERIVED_FIELDS.find(key => Object.prototype.hasOwnProperty.call(patch, key))
  if (derived !== undefined) throw new Error(`assignment ${derived} must not be written directly`)
}

// 交接意图（brief/context/证据）可以改写；派生状态不行。
export const updateAssignment = (store, id, patch) => {
  assertFactPatch(patch)
  return store.updateAssignment(id, assignment => {
    Object.assign(assignment, patch)
    return true
  })
}

// 事实是真相：发送、交回、关闭各自只写一次；submittedAt 是“最近一次交回”，
// 关闭后不再接受新事实。没有 status 字段。
const applyFact = (assignment, fact = {}) => {
  if (fact.sentAt !== undefined) {
    if (assignment.closedAt) return false
    if (!assignment.sentAt) assignment.sentAt = fact.sentAt
  }
  if (fact.deliveryFailedAt !== undefined) {
    if (!assignment.deliveryFailedAt) assignment.deliveryFailedAt = fact.deliveryFailedAt
  }
  if (fact.submittedAt !== undefined) {
    if (assignment.closedAt) return false
    assignment.submittedAt = fact.submittedAt
  }
  if (fact.closedAt !== undefined) {
    if (assignment.closedAt) return assignment.closedAt === fact.closedAt
    assignment.closedAt = fact.closedAt
    assignment.closeReason = fact.closeReason ?? 'failed'
  }
  return true
}

const factEventOf = fact => {
  if (fact.closedAt !== undefined) return 'assignment.closed'
  if (fact.submittedAt !== undefined) return 'assignment.submitted'
  if (fact.sentAt !== undefined) return 'assignment.sent'
  if (fact.deliveryFailedAt !== undefined) return 'assignment.delivery_failed'
  return null
}

const emitAssignmentEvent = (store, updated, event, extra = {}) => {
  if (updated === null || event === null || typeof store.appendEvent !== 'function') return
  try {
    store.appendEvent(updated.roomId, event, {
      assignmentId: updated.id,
      roundId: updated.workRoundId ?? null,
      stage: updated.stageIndex ?? 0,
      ...(updated.toMemberId === undefined ? {} : { memberId: updated.toMemberId }),
      ...(updated.reason === undefined ? {} : { reason: updated.reason }),
      ...extra,
    })
  } catch (error) {
    log.warn(`[lodge] assignment event failed: ${error?.message ?? error}`)
  }
}

// 新写点只记事实；返回 null 表示这一笔与已有事实冲突。
export const recordFact = (store, id, fact = {}, patch = {}) => {
  assertFactPatch(patch)
  const updated = store.updateAssignment(id, assignment => {
    Object.assign(assignment, patch)
    return applyFact(assignment, fact)
  })
  emitAssignmentEvent(store, updated, factEventOf(fact), {
    ...(fact.closeReason === undefined ? {} : { closeReason: fact.closeReason }),
  })
  return updated
}

// 写点的语义入口：发送、交回、关闭、送达失败各说各的事，不碰状态字符串。
export const markSent = (store, id, patch = {}) => recordFact(store, id, { sentAt: patch.sentAt ?? now() }, patch)
export const markSubmitted = (store, id, patch = {}) => recordFact(store, id, { submittedAt: now() }, patch)
export const markDeliveryFailed = (store, id, patch = {}) => (
  recordFact(store, id, { deliveryFailedAt: now() }, patch)
)
export const closeAssignment = (store, id, closeReason, patch = {}) => (
  recordFact(store, id, { closedAt: now(), closeReason }, patch)
)

