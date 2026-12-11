import { markBlocked } from './blocked-write.js'
import { closeAssignment } from '../../../assignments.js'
import { decideComplete, decideFinish } from '../plan/complete-decision.js'
import { traceOfDelivery } from '../delivery/delivery.js'
import { BLOCKED_REASON, STAGE_STATE } from '../../../../../shared/states.js'

// 收口的执行器：判断在 plan/complete-decision.js，这里只把 effect 列表落到 store 和文件。
export const createRoomCompleter = ({ store, emit, roomFiles, workspace }) => {
  const { readMessages, readAssignments, readEvents, appendMessage, appendEvent } = store

  // 已经验收通过、却收不了口：不能停在“等人签收”这张没有动作的卡上。
  // 落成房间的停因，人看得到原因；也避免自动签收看到 signoff 又反复重试。
  const stopAtCompletion = (room, text) => {
    const stages = Array.isArray(room.stages) ? room.stages : []
    const active = stages.findIndex(stage => stage?.state === STAGE_STATE.active)
    const index = active >= 0 ? active : Math.max(0, stages.length - 1)
    const blocked = markBlocked({
      store,
      roomId: room.id,
      emit,
      stage: index,
      reason: BLOCKED_REASON.completion,
      text: String(text ?? '').slice(0, 500),
      preserve: [BLOCKED_REASON.completion],
    })
    // 返回落库后的房间：调用方再 emit 时不能把“还停在签收”的旧快照又送出去，
    // 否则自动签收会看着旧快照再确认一次。
    return blocked ?? room
  }

  const completeRoom = room => {
    const assignments = readAssignments(room.id, { limit: 500 })
    const messages = readMessages(room.id)
    const roomWorkspace = workspace.provider(room)
    const capabilities = roomWorkspace.capabilities()
    // 完成门、交付清单和复核门读同一份收据；清单里也带上这些引用。
    const events = typeof readEvents === 'function' ? readEvents(room.id, 5000) : []
    const decision = decideComplete({
      room,
      assignments,
      messages,
      events,
      capabilities,
      roomRoot: typeof roomFiles.roomRootOf === 'function' ? roomFiles.roomRootOf(room) : '',
      completedAt: Date.now(),
    })

    for (const item of decision.closeAssignments ?? []) {
      closeAssignment(store, item.id, item.reason)
    }
    if (decision.action === 'return') return room
    if (decision.action === 'blocked') {
      for (const notice of decision.messages ?? []) appendMessage(room.id, notice)
      return stopAtCompletion(room, decision.messages?.[0]?.text ?? '')
    }
    if (decision.action === 'demo') {
      if (decision.conclusion !== null) appendMessage(room.id, decision.conclusion)
      for (const event of decision.events ?? []) appendEvent(room.id, event.type, event.payload)
      for (const notice of decision.messages ?? []) appendMessage(room.id, notice)
      return room
    }

    roomFiles.writeConclusion(room)
    let committed = false
    let commitHash = null
    if (decision.persistence === 'commit') {
      committed = roomWorkspace.persistRoom({ room, files: decision.delivered }) === true
      if (committed && capabilities.commit === true) {
        try {
          commitHash = roomWorkspace.head({ path: roomFiles.roomRootOf(room) })
        } catch {
          commitHash = null
        }
      }
    }

    const finish = decideFinish({ decision, capabilities, committed, commitHash })
    for (const event of finish.events) appendEvent(room.id, event.type, event.payload)
    for (const notice of finish.messages) appendMessage(room.id, notice)
    // 完成时的事实和终态同一个事务：义务收口 + 交付追溯快照，不能先完成再改终态轮。
    const roundId = room.workRound?.id ?? finish.finish?.roundId ?? null
    const epoch = Number(room.workRound?.sessionEpoch ?? 0)
    const openObligations = (room.workRound?.obligations ?? [])
      .filter(item => item?.state === 'open' || item?.state === 'assigned')
    const facts = [
      ...openObligations.map(item => ({
        type: 'obligation.completed',
        idempotencyKey: `obligation:${item.id}:completed`,
        payload: { obligationId: item.id, state: 'completed' },
      })),
      ...(roundId === null ? [] : [{
        type: 'delivery.snapshot',
        // 退回后再次交付要留第二份快照，不能被上一次的幂等键挡住。
        idempotencyKey: `delivery:${roundId}:e${epoch}`,
        payload: traceOfDelivery(room, messages, {
          events,
          completedAt: decision.completedAt ?? Date.now(),
          commit: committed && capabilities.commit === true ? commitHash : null,
        }),
      }]),
    ]
    const finished = store.finishWorkRound?.({
      ...finish.finish,
      roomId: room.id,
      message: finish.message,
      facts,
    }) ?? null
    if (finished === null) {
      appendMessage(room.id, { kind: 'system', text: '这一轮没能收口，还停在原来这一步；待处理。' })
      return stopAtCompletion(room, '这一轮没能收口，还停在原来这一步；待处理。')
    }
    if (finished.round !== null && finished.round !== undefined) emit('round', finished.round)
    if (finished.room !== null && finished.room !== undefined) emit('room', finished.room)
    return finished.room ?? store.readRoom(room.id) ?? room
  }

  return { completeRoom }
}
