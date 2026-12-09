import { ROOM_STATE, ROUND_STATUS, TERMINAL_ROUND_STATUSES, WORK_ITEM_STATUS } from '../../../shared/states.js'
import { ROUND_FIELDS } from '../../../shared/work-round.js'

// work_round 的持久读写：一轮的目标、阶段、决策、费用和终态。
export const createRoundStore = ({ db, goals = null }) => {
  const nextWorkRoundOrdinal = roomId => Number(
    db.prepare('SELECT COALESCE(MAX(ordinal), 0) + 1 AS next FROM work_round WHERE room_id = ?').get(roomId)?.next ?? 1,
  )

  const writeWorkRound = round => {
    const now = Date.now()
    const stored = {
      ...round,
      ordinal: Number.isInteger(round.ordinal) ? round.ordinal : nextWorkRoundOrdinal(round.roomId),
      status: typeof round.status === 'string' ? round.status : ROUND_STATUS.planning,
      createdAt: round.createdAt ?? now,
      updatedAt: round.updatedAt ?? now,
      version: Number(round.version ?? 1),
    }
    db.prepare(
      'INSERT INTO work_round (id, room_id, project_id, goal_id, ordinal, status, payload, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET project_id = excluded.project_id, goal_id = excluded.goal_id, ordinal = excluded.ordinal, status = excluded.status, payload = excluded.payload, version = excluded.version, updated_at = excluded.updated_at',
    ).run(
      stored.id, stored.roomId, stored.projectId ?? null, stored.goalId ?? null, stored.ordinal, stored.status,
      JSON.stringify(stored), stored.version, stored.createdAt, stored.updatedAt,
    )
    if (goals !== null) goals.writeGoalForRound(stored)
    return stored
  }

  const readWorkRound = (id, roomId = null) => {
    const row = roomId === null
      ? db.prepare('SELECT payload, version, applied_seq FROM work_round WHERE id = ?').get(id)
      : db.prepare('SELECT payload, version, applied_seq FROM work_round WHERE id = ? AND room_id = ?').get(id, roomId)
    if (row === undefined) return null
    return { ...JSON.parse(row.payload), version: row.version, appliedSeq: Number(row.applied_seq) || 0 }
  }

  const readWorkRounds = roomId => db.prepare(
    'SELECT payload, version, applied_seq FROM work_round WHERE room_id = ? ORDER BY ordinal',
  ).all(roomId).map(row => ({ ...JSON.parse(row.payload), version: row.version, appliedSeq: Number(row.applied_seq) || 0 }))

  const readWorkRoundsByProject = projectId => db.prepare(
    'SELECT payload, version, applied_seq FROM work_round WHERE project_id = ? ORDER BY updated_at DESC',
  ).all(projectId).map(row => ({ ...JSON.parse(row.payload), version: row.version, appliedSeq: Number(row.applied_seq) || 0 }))

  const updateWorkRound = (id, mutate) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const row = db.prepare('SELECT payload, version FROM work_round WHERE id = ?').get(id)
      if (row === undefined) { db.exec('ROLLBACK'); return null }
      const round = JSON.parse(row.payload)
      // 终态轮只读：完成、拒绝、失败、停止、被替代之后不再接受改写。
      if (TERMINAL_ROUND_STATUSES.has(round.status)) { db.exec('ROLLBACK'); return null }
      const change = mutate(round)
      if (change === null || change === undefined || change === false) { db.exec('ROLLBACK'); return null }
      const version = Number(row.version) + 1
      round.version = version
      round.updatedAt = Date.now()
      db.prepare(
        'UPDATE work_round SET project_id = ?, goal_id = ?, ordinal = ?, status = ?, payload = ?, version = ?, updated_at = ? WHERE id = ? AND version = ?',
      ).run(
        round.projectId ?? null, round.goalId ?? null, round.ordinal ?? 1, round.status ?? 'planning',
        JSON.stringify(round), version, round.updatedAt, id, row.version,
      )
      if (goals !== null) goals.writeGoalForRound(round)
      db.exec('COMMIT')
      return round
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  const deleteWorkRoundsForRoom = roomId => Number(
    db.prepare('DELETE FROM work_round WHERE room_id = ?').run(roomId).changes,
  )

  return {
    nextWorkRoundOrdinal,
    writeWorkRound,
    readWorkRound,
    readWorkRounds,
    readWorkRoundsByProject,
    updateWorkRound,
    deleteWorkRoundsForRoom,
  }
}

// 一轮开始/结束的事务：轮次、房间指针、事件一起提交。
export const createRoundLifecycleStore = ({ db, readRoom, writeWorkRound, readWorkRound, insertEvent, mirrorEvent, persistMessage = null, mirrorMessage = null, emitMessage = null, projectFacts = null, writeFacts = null }) => {
  const startWorkRound = ({ roomId, round, message = null }) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const open = db.prepare(
        `SELECT id FROM work_round WHERE room_id = ? AND status IN ('${ROUND_STATUS.planning}', '${ROUND_STATUS.active}') LIMIT 1`,
      ).get(roomId)
      if (open !== undefined) { db.exec('ROLLBACK'); return null }
      const roomRow = db.prepare('SELECT payload, version FROM room WHERE id = ?').get(roomId)
      if (roomRow === undefined) { db.exec('ROLLBACK'); return null }
      const stored = writeWorkRound(round)
      const room = JSON.parse(roomRow.payload)
      room.state = ROOM_STATE.active
      room.activeRoundId = stored.id
      room.idle = false
      room.noProgress = 0
      room.pauseReason = null
      // 轮次字段只留在 work_round；房间 payload 里的同名字段全部清掉。
      for (const field of ROUND_FIELDS) delete room[field]
      room.version = Number(roomRow.version) + 1
      db.prepare('UPDATE room SET payload = ?, version = ? WHERE id = ? AND version = ?')
        .run(JSON.stringify(room), room.version, roomId, roomRow.version)
      // 开轮和用户那句话同一个事务：要么都在，要么都不在。
      const storedMessage = message === null || persistMessage === null
        ? null
        : persistMessage({ ...message, roomId, workRoundId: stored.id }, { transcript: false })
      const event = insertEvent(roomId, {
        type: 'round.started',
        v: 2,
        payload: {
          roundId: stored.id,
          ordinal: stored.ordinal,
          stages: (Array.isArray(stored.stages) ? stored.stages : []).map(stage => ({
            title: stage.title,
            kind: stage.kind,
            deliverable: stage.deliverable ?? '',
            assignees: Array.isArray(stage.assignees) ? stage.assignees : [],
          })),
          snapshot: stored,
        },
      })
      // 快照和 round.started 同一个事务：水位从这里开始，后续增量接在它后面。
      db.prepare('UPDATE work_round SET applied_seq = ? WHERE id = ?').run(event.seq, stored.id)
      db.exec('COMMIT')
      mirrorEvent(roomId, event)
      if (storedMessage !== null) {
        mirrorMessage?.(storedMessage)
        emitMessage?.(storedMessage, storedMessage.seq)
      }
      return { round: stored, room: readRoom(roomId), message: storedMessage }
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  // 轮次收口时取消它名下的待办和未终态交接；恢复路径也复用这一份，
  // 不再出现“轮次已结束，旧租约还能被领走”。
  const cancelRoundScopedWork = ({ roomId, roundId, reason = null, now = Date.now() }) => {
    const workItems = db.prepare(
      `UPDATE work_item SET status = '${WORK_ITEM_STATUS.cancelled}', lease_until = NULL, updated_at = ? WHERE room_id = ? AND round_id = ? AND status IN ('${WORK_ITEM_STATUS.pending}', '${WORK_ITEM_STATUS.leased}')`,
    ).run(now, roomId, roundId)
    const assignmentEvents = []
    if (reason !== null) {
      const rows = db.prepare(
        "SELECT id, payload FROM assignment WHERE room_id = ? AND work_round_id = ? AND json_extract(payload, '$.closedAt') IS NULL",
      ).all(roomId, roundId)
      for (const row of rows) {
        const assignment = JSON.parse(row.payload)
        Object.assign(assignment, {
          closedAt: now,
          closeReason: 'cancelled',
          updatedAt: now,
        })
        db.prepare('UPDATE assignment SET updated_at = ?, payload = ? WHERE id = ?')
          .run(now, JSON.stringify(assignment), row.id)
        assignmentEvents.push(insertEvent(roomId, {
          type: 'assignment.closed',
          payload: {
            assignmentId: row.id,
            roundId,
            stage: assignment.stageIndex ?? 0,
            closeReason: 'cancelled',
            ...(assignment.toMemberId === undefined ? {} : { memberId: assignment.toMemberId }),
          },
        }))
      }
    }
    return { workItems: Number(workItems.changes ?? 0), assignmentEvents }
  }

  // 启动恢复发现房间指向已结束的轮次时调用：轮次内容不动，只清掉它名下未收口的活。
  const cancelRoundWork = ({ roomId, roundId, reason = '轮次已经结束' }) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const roundRow = db.prepare('SELECT payload FROM work_round WHERE id = ? AND room_id = ?').get(roundId, roomId)
      if (roundRow === undefined) { db.exec('ROLLBACK'); return null }
      const cancelled = cancelRoundScopedWork({ roomId, roundId, reason })
      db.exec('COMMIT')
      for (const event of cancelled.assignmentEvents) mirrorEvent(roomId, event)
      return { roundId, ...cancelled }
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  const finishWorkRound = ({
    roomId,
    roundId,
    status,
    patch = {},
    roomPatch = {},
    eventType = '',
    eventPayload = {},
    idempotencyKey = null,
    message = null,
    cancelAssignmentsReason = null,
    // 完成时的事实和终态同一个事务：义务收口、交付快照不能等完成后再改终态轮。
    facts = [],
    actor = 'platform',
  }) => {
    const assignmentEvents = []
    db.exec('BEGIN IMMEDIATE')
    try {
      if (idempotencyKey !== null) {
        const prior = db.prepare(
          'SELECT 1 FROM room_event WHERE room_id = ? AND idempotency_key = ?',
        ).get(roomId, idempotencyKey)
        if (prior !== undefined) {
          db.exec('ROLLBACK')
          return { duplicate: true, round: readWorkRound(roundId, roomId), room: readRoom(roomId) }
        }
      }
      const roundRow = db.prepare('SELECT payload, version FROM work_round WHERE id = ? AND room_id = ?').get(roundId, roomId)
      if (roundRow === undefined) { db.exec('ROLLBACK'); return null }
      const round = JSON.parse(roundRow.payload)
      if (TERMINAL_ROUND_STATUSES.has(round.status)) {
        db.exec('ROLLBACK')
        return { round, room: readRoom(roomId) }
      }
      Object.assign(round, patch, { status, updatedAt: Date.now(), version: Number(roundRow.version) + 1 })
      db.prepare(
        'UPDATE work_round SET project_id = ?, ordinal = ?, status = ?, payload = ?, version = ?, updated_at = ? WHERE id = ? AND version = ?',
      ).run(
        round.projectId ?? null, round.ordinal ?? 1, round.status,
        JSON.stringify(round), round.version, round.updatedAt, roundId, roundRow.version,
      )
      // 轮次结束，属于这一轮的待办一起作废；房间级的卡（如审批）不受影响。
      // 交接和轮次在同一个事务里收口：不会出现“轮次结束了，交接还挂着 sent”。
      const cancelled = cancelRoundScopedWork({ roomId, roundId, reason: cancelAssignmentsReason })
      assignmentEvents.push(...cancelled.assignmentEvents)
      const roomRow = db.prepare('SELECT payload, version FROM room WHERE id = ?').get(roomId)
      if (roomRow === undefined) { db.exec('ROLLBACK'); return null }
      const room = JSON.parse(roomRow.payload)
      room.activeRoundId = null
      room.lastRoundId = roundId
      room.idle = true
      if (room.archivedAt !== undefined && room.archivedAt !== null) room.state = ROOM_STATE.stopped
      else if (room.state !== ROOM_STATE.stopped) room.state = ROOM_STATE.idle
      if (room.state === ROOM_STATE.idle) room.pauseReason = null
      Object.assign(room, roomPatch)
      room.version = Number(roomRow.version) + 1
      db.prepare('UPDATE room SET payload = ?, version = ? WHERE id = ? AND version = ?')
        .run(JSON.stringify(room), room.version, roomId, roomRow.version)
      const event = eventType === ''
        ? null
        : insertEvent(roomId, {
          type: eventType,
          payload: { ...eventPayload, roundId, status, at: round.updatedAt },
          idempotencyKey,
        })
      // 终态快照和这条事件同一个事务：快照水位推进到它，重放不会回头再应用一遍。
      if (event !== null && Number.isInteger(event.seq) && event.seq > 0) {
        db.prepare('UPDATE work_round SET applied_seq = ? WHERE id = ? AND applied_seq < ?')
          .run(event.seq, roundId, event.seq)
      }
      // 结论和轮次完成同一个事务：不会留下“有结论、轮次还没结束”的半状态。
      const storedMessage = message === null || persistMessage === null
        ? null
        : persistMessage({ ...message, roomId, workRoundId: roundId }, { transcript: false })
      // 事实走和 appendFacts 同一份插入/投影逻辑，不在这里另写一套。
      // 两个端口都硬断言：只写事实、不做投影，等于制造半状态。
      const pendingFacts = Array.isArray(facts) ? facts.filter(Boolean) : []
      if (pendingFacts.length > 0) {
        if (typeof writeFacts !== 'function') throw new Error('事实写入端口没有接上')
        if (typeof projectFacts !== 'function') throw new Error('事实投影端口没有接上')
        writeFacts({ roomId, roundId, actor, facts: pendingFacts, project: projectFacts })
      }
      db.exec('COMMIT')
      if (event !== null) mirrorEvent(roomId, event)
      for (const assignmentEvent of assignmentEvents) mirrorEvent(roomId, assignmentEvent)
      // 事实只进 DB 事实日志（appendFacts 也一样）：SQLite 是真相，事件镜像只补崩溃窗口。
      if (storedMessage !== null) {
        mirrorMessage?.(storedMessage)
        emitMessage?.(storedMessage, storedMessage.seq)
      }
      return { round: readWorkRound(roundId, roomId), room: readRoom(roomId), message: storedMessage }
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  // 停下的一轮接回来、交付过的一轮被退回：轮次、房间指针和事件一起提交；目标、阶段和证据都不动。
  // 终态轮次只有这两条主动重开的路（人按继续 / 人要求退回），不经过通用的写入口。
  const reopenWorkRound = ({ roomId, roundId }) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const roundRow = db.prepare('SELECT payload, version FROM work_round WHERE id = ? AND room_id = ?').get(roundId, roomId)
      if (roundRow === undefined) { db.exec('ROLLBACK'); return null }
      const round = JSON.parse(roundRow.payload)
      const fromCompleted = round.status === ROUND_STATUS.completed
      if (round.status !== ROUND_STATUS.stopped && !fromCompleted) {
        db.exec('ROLLBACK')
        return { round: readWorkRound(roundId, roomId), room: readRoom(roomId) }
      }
      round.status = ROUND_STATUS.active
      // 重开是新的会话边界：工作副本可能已经变过，不能让成员接着旧记忆做。
      round.sessionEpoch = Number(round.sessionEpoch ?? 0) + 1
      delete round.stopReason
      // 交付过的一轮退回后不再算完成：完成时间和完成快照一起撤掉，交付记录照常留着。
      if (fromCompleted) {
        delete round.completedAt
        delete round.completedCommit
        delete round.completion
      }
      round.updatedAt = Date.now()
      round.version = Number(roundRow.version) + 1
      db.prepare(
        'UPDATE work_round SET status = ?, payload = ?, version = ?, updated_at = ? WHERE id = ? AND version = ?',
      ).run(round.status, JSON.stringify(round), round.version, round.updatedAt, roundId, roundRow.version)
      const roomRow = db.prepare('SELECT payload, version FROM room WHERE id = ?').get(roomId)
      if (roomRow === undefined) { db.exec('ROLLBACK'); return null }
      const stored = JSON.parse(roomRow.payload)
      stored.activeRoundId = roundId
      stored.lastRoundId = roundId
      stored.state = ROOM_STATE.active
      stored.idle = false
      stored.noProgress = 0
      stored.pauseReason = null
      stored.version = Number(roomRow.version) + 1
      db.prepare('UPDATE room SET payload = ?, version = ? WHERE id = ? AND version = ?')
        .run(JSON.stringify(stored), stored.version, roomId, roomRow.version)
      const event = insertEvent(roomId, {
        type: fromCompleted ? 'round.reopened' : 'round.resumed',
        payload: { roundId },
      })
      db.exec('COMMIT')
      mirrorEvent(roomId, event)
      return { round: readWorkRound(roundId, roomId), room: readRoom(roomId) }
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  return { startWorkRound, finishWorkRound, reopenWorkRound, cancelRoundWork }
}
