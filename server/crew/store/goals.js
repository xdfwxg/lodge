// goal 是目标的读模型：身份和标题落表，状态由它下面的轮次投影出来。
// 它不拥有写状态；轮次仍是唯一真相。
import { GOAL_STATUS, ROUND_STATUS } from '../../../shared/states.js'

const OPEN = new Set([ROUND_STATUS.planning, ROUND_STATUS.active])
const BLOCKED = new Set([ROUND_STATUS.failed, ROUND_STATUS.rejected, ROUND_STATUS.stopped])

const statusOf = rounds => {
  const statuses = rounds.map(round => round?.status).filter(Boolean)
  if (statuses.some(status => OPEN.has(status))) return GOAL_STATUS.open
  if (statuses.includes(ROUND_STATUS.completed)) return GOAL_STATUS.done
  if (statuses.some(status => BLOCKED.has(status))) return GOAL_STATUS.blocked
  if (statuses.length === 0) return GOAL_STATUS.open
  return GOAL_STATUS.cancelled
}

const completedAtOf = rounds => {
  const times = rounds
    .map(round => (Number.isFinite(round?.completedAt) ? round.completedAt : round?.updatedAt))
    .filter(value => Number.isFinite(value))
  return times.length === 0 ? null : Math.max(...times)
}

export const createGoalStore = ({ db }) => {
  const writeGoalForRound = round => {
    const id = typeof round?.goalId === 'string' && round.goalId !== '' ? round.goalId : ''
    const roomId = typeof round?.roomId === 'string' && round.roomId !== '' ? round.roomId : ''
    if (id === '' || roomId === '') return null
    const now = Date.now()
    const existing = db.prepare('SELECT payload FROM goal WHERE id = ?').get(id)
    const previous = existing === undefined ? null : JSON.parse(existing.payload)
    const payload = {
      id,
      roomId,
      title: typeof round.goal === 'string' ? round.goal : (round.name ?? ''),
      createdAt: Number.isFinite(previous?.createdAt) ? previous.createdAt : (round.startedAt ?? now),
    }
    db.prepare(
      'INSERT INTO goal (id, room_id, payload, version, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?) ON CONFLICT(id) DO UPDATE SET room_id = excluded.room_id, payload = excluded.payload, version = goal.version + 1, updated_at = excluded.updated_at',
    ).run(id, roomId, JSON.stringify(payload), payload.createdAt, now)
    return payload
  }

  const readGoal = (id, roomId = null) => {
    if (typeof id !== 'string' || id === '') return null
    const row = roomId === null
      ? db.prepare('SELECT payload FROM goal WHERE id = ?').get(id)
      : db.prepare('SELECT payload FROM goal WHERE id = ? AND room_id = ?').get(id, roomId)
    if (row === undefined) return null
    const goal = JSON.parse(row.payload)
    const rounds = (roomId === null
      ? db.prepare('SELECT payload FROM work_round WHERE goal_id = ? ORDER BY ordinal').all(id)
      : db.prepare('SELECT payload FROM work_round WHERE goal_id = ? AND room_id = ? ORDER BY ordinal').all(id, roomId)
    ).map(item => JSON.parse(item.payload))
    const status = statusOf(rounds)
    return {
      id: goal.id,
      roomId: goal.roomId,
      title: goal.title ?? '',
      status,
      createdAt: Number.isFinite(goal.createdAt) ? goal.createdAt : null,
      startedAt: Number.isFinite(goal.createdAt) ? goal.createdAt : null,
      completedAt: status === GOAL_STATUS.open ? null : completedAtOf(rounds),
    }
  }

  const backfillFromRounds = () => {
    const rows = db.prepare('SELECT payload FROM work_round WHERE goal_id IS NOT NULL').all()
    for (const row of rows) {
      const round = JSON.parse(row.payload)
      const id = typeof round?.goalId === 'string' ? round.goalId : ''
      if (id === '') continue
      if (db.prepare('SELECT 1 FROM goal WHERE id = ?').get(id) !== undefined) continue
      writeGoalForRound(round)
    }
  }

  return { writeGoalForRound, readGoal, backfillFromRounds }
}
