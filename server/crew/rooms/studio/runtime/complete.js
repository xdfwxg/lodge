import { closeAssignment } from '../../../assignments.js'
import { decideComplete, decideFinish } from '../plan/complete-decision.js'
import { traceOfDelivery } from '../delivery/delivery.js'

// 收口的执行器：判断在 plan/complete-decision.js，这里只把 effect 列表落到 store 和文件。
export const createRoomCompleter = ({ store, emit, roomFiles, workspace }) => {
  const { readMessages, readAssignments, appendMessage, appendEvent } = store

  const completeRoom = room => {
    const assignments = readAssignments(room.id, { limit: 500 })
    const messages = readMessages(room.id)
    const roomWorkspace = workspace.provider(room)
    const capabilities = roomWorkspace.capabilities()
    const decision = decideComplete({
      room,
      assignments,
      messages,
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
      return room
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
    const finished = store.finishWorkRound?.({
      ...finish.finish,
      roomId: room.id,
      message: finish.message,
    }) ?? null
    if (finished === null) {
      appendMessage(room.id, { kind: 'system', text: '这一轮没能收口，还停在原来这一步；待处理。' })
      return room
    }
    // 完成时所有义务都要收口：执行成功了，复核也给完判定了，不能留下 open 义务。
    try {
      const current = store.readRoom(room.id) ?? finished.room ?? room
      const roundId = finished.round?.id ?? current.workRound?.id ?? null
      const open = (current.workRound?.obligations ?? [])
        .filter(item => item?.state === 'open' || item?.state === 'assigned')
      if (roundId !== null && open.length > 0) {
        store.appendFacts?.({
          roomId: room.id,
          roundId,
          actor: 'platform',
          facts: open.map(item => ({
            type: 'obligation.completed',
            idempotencyKey: `obligation:${item.id}:completed`,
            payload: { obligationId: item.id, state: 'completed' },
          })),
        })
      }
    } catch {}
    // 交付追溯快照：完成那一刻的合同版本、每条要求、证据、判定和返工次数。
    try {
      const roundId = finished.round?.id ?? room.workRound?.id ?? null
      if (roundId !== null) {
        store.appendFacts?.({
          roomId: room.id,
          roundId,
          actor: 'platform',
          facts: [{
            type: 'delivery.snapshot',
            idempotencyKey: `delivery:${roundId}`,
            payload: traceOfDelivery(finished.room ?? room, messages),
          }],
        })
      }
    } catch {}
    if (finished.round !== null && finished.round !== undefined) emit('round', finished.round)
    if (finished.room !== null && finished.room !== undefined) emit('room', finished.room)
    return finished.room ?? store.readRoom(room.id) ?? room
  }

  return { completeRoom }
}
