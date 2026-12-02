// 监督面事实的房间侧消费者：只记事实，不判停、不写业务消息。
// 影子阶段先把 nudge / pause / expired 落进 room.supervisor，接管时房间再从这里读。

export const supervisorFactOf = room => room?.supervisor ?? null

export const applySupervisorFact = (store, fact) => {
  if (fact === null || typeof fact !== 'object' || typeof fact.roomId !== 'string' || fact.roomId === '') return null
  return store.updateRoom(fact.roomId, room => {
    if (room === null || room === undefined) return null
    const prior = room.supervisor
    if (prior !== null && prior !== undefined
      && prior.kind === fact.kind && prior.turnId === fact.turnId && prior.at === fact.at) {
      return null
    }
    const next = {
      kind: fact.kind,
      turnId: fact.turnId,
      at: fact.at,
      ...(fact.idleFor === undefined ? {} : { idleFor: fact.idleFor }),
      ...(fact.remainingMs === undefined ? {} : { remainingMs: fact.remainingMs }),
    }
    room.supervisor = next
    return { events: [{ type: 'room.supervisor', payload: next }] }
  })
}

export const clearSupervisorFact = (store, roomId) => {
  if (typeof roomId !== 'string' || roomId === '') return null
  return store.updateRoom(roomId, room => {
    if (room === null || room === undefined || room.supervisor === undefined || room.supervisor === null) return null
    delete room.supervisor
    return { events: [{ type: 'room.supervisor_cleared', payload: {} }] }
  })
}
