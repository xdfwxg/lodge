// 回合命运的副作用的唯一执行器：reducer 只给顺序和数据，这里按顺序执行。
// 不判断规则、不改 outcome；需要新行为时加一个 effect，而不是在 capture 里再写一个 if。
import { activeDispatchAssignments, closeAssignment, isOpenAssignment } from '../../../assignments.js'
import { deliverSystem } from '../../../system-delivery.js'
import { systemNotice } from '../../../notices.js'

const HANDLERS = {
  diagnose: (scope, { outcome, extra = {} }) => scope.writeTurn(outcome, extra),

  // 已经收口的回合在内存里只认一次；真正跨重启的 dedupe 仍由入口的 claimFrame 负责。
  markCaptured: (scope, { dropCalls = false } = {}) => {
    scope.state.capturedTurns.add(scope.turnId)
    if (dropCalls) scope.state.turns.delete(scope.turnId)
  },

  event: (scope, { type, payload }) => scope.store.appendEvent(scope.roomId, type, payload),

  message: (scope, { message }) => scope.store.appendMessage(scope.roomId, message),

  emitRoom: (scope, { room = null } = {}) => {
    scope.emit?.('room', room ?? scope.store.readRoom(scope.roomId))
  },

  closeAssignment: (scope, { reason }) => {
    if (scope.assignment !== null && scope.assignment !== undefined) {
      closeAssignment(scope.store, scope.assignment.id, reason)
    }
  },

  // 这一拍没人交回/没有产出：收掉整合队列，或者让剩下的人继续合。
  settle: (scope, { noticeText }) => {
    const done = scope.integrator.settle(scope.memberId, scope.turnId, true)
    if (done === null) return
    const remaining = done.workers.filter(worker => !done.failed.includes(worker))
    if (remaining.length === 0) {
      systemNotice({
        store: scope.store,
        roomId: scope.roomId,
        text: noticeText,
        meta: { stall: { stage: done.stageIndex } },
      })
      scope.emit?.('room', scope.store.readRoom(scope.roomId))
      return
    }
    void scope.integrator.enqueue(() => scope.integrator.integrate({
      ...done,
      workers: remaining,
      turnId: scope.turnId,
    }))
  },

  closeOtherAssignments: scope => {
    for (const item of activeDispatchAssignments(scope.store, scope.roomId, scope.stageIndex)) {
      if (item.toMemberId !== scope.memberId) continue
      if (!isOpenAssignment(item)) continue
      if (scope.assignment !== null && item.id === scope.assignment.id) continue
      closeAssignment(scope.store, item.id, 'failed')
    }
  },

  deliver: (scope, { text, label }) => {
    const { sendToMember } = scope
    void deliverSystem({
      store: scope.store,
      roomId: scope.roomId,
      memberId: scope.memberId,
      text,
      label,
      send: (memberId, body, options) => sendToMember(memberId, body, options),
    }).catch(error => {
      systemNotice({ store: scope.store, roomId: scope.roomId, text: '补交提醒没有送到；待处理。', error })
    })
  },

  reviewFail: (scope, { reason }) => {
    scope.review.fail?.({ memberId: scope.memberId, reason })
  },

  recordProgress: (scope, { progressed }) => scope.state.recordTurn(progressed),
}

export const applyTurnFateEffects = (scope, effects) => {
  for (const effect of effects) {
    const handler = HANDLERS[effect.kind]
    if (handler !== undefined) handler(scope, effect)
  }
}
