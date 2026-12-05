import { randomUUID } from 'node:crypto'
import { WORK_ITEM_STATUS } from '../../../shared/states.js'

const S = WORK_ITEM_STATUS

// 一条持久 work item 管定时、审批、重试和启动回收；同一间房同一时刻只让一个 worker 领取。
export const createWorkStore = ({ db }) => {
  const enqueueWork = ({
    id = randomUUID(),
    roomId,
    roundId = null,
    kind,
    payload = {},
    dedupeKey = null,
    availableAt = Date.now(),
    maxAttempts = 3,
  }) => {
    if (typeof roomId !== 'string' || roomId === '' || typeof kind !== 'string' || kind === '') return null
    const now = Date.now()
    const at = Number(availableAt)
    if (!Number.isFinite(at)) return null
    if (dedupeKey !== null) {
      // 死信不占位：failed 行已经被死信事实取代，同一意图的重试要能重新排上。
      // pending / leased / done 仍然挡住重复投递；done 的 key 也保留，防止历史重放。
      const keyRow = db.prepare(
        'SELECT id, status FROM work_item WHERE room_id = ? AND dedupe_key = ?',
      ).get(roomId, dedupeKey)
      if (keyRow !== undefined) {
        if (keyRow.status !== S.failed) return null
        db.prepare('DELETE FROM work_item WHERE id = ?').run(keyRow.id)
      }
      // 邮箱这类入口 id 和 dedupeKey 相同：同一个 id 的 failed 行也要让位，否则主键先挡住。
      const idRow = db.prepare('SELECT status FROM work_item WHERE id = ?').get(id)
      if (idRow !== undefined) {
        if (idRow.status !== S.failed) return null
        db.prepare('DELETE FROM work_item WHERE id = ?').run(id)
      }
      const result = db.prepare(
        `INSERT OR IGNORE INTO work_item (id, room_id, round_id, kind, payload, status, attempts, max_attempts, available_at, dedupe_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
      ).run(id, roomId, roundId, kind, JSON.stringify(payload), S.pending, Math.max(1, maxAttempts), at, dedupeKey, now, now)
      return result.changes > 0 ? { id, roomId, roundId, kind, payload, dedupeKey, availableAt: at, createdAt: now } : null
    }
    // 同一个 id 再投一次是“重设到点时间”：重开一项已领或被取消的活；
    // 已经完成的活不再回到 pending，否则重复调用会把历史工作重放一遍。
    const result = db.prepare(
      `INSERT INTO work_item (id, room_id, round_id, kind, payload, status, attempts, max_attempts, available_at, dedupe_key, lease_until, lease_token, last_error, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, NULL, NULL, NULL, NULL, ?, ?) ON CONFLICT(id) DO UPDATE SET room_id = excluded.room_id, round_id = excluded.round_id, kind = excluded.kind, payload = excluded.payload, status = excluded.status, attempts = 0, max_attempts = excluded.max_attempts, available_at = excluded.available_at, lease_until = NULL, lease_token = NULL, last_error = NULL, updated_at = excluded.updated_at WHERE work_item.status != '${S.done}'`,
    ).run(id, roomId, roundId, kind, JSON.stringify(payload), S.pending, Math.max(1, maxAttempts), at, now, now)
    return Number(result.changes) > 0 ? { id, roomId, roundId, kind, payload, dedupeKey, availableAt: at, createdAt: now } : null
  }

  // id 可选：效果队列在入队后当场执行时，按 id 领刚写下的那一条，不抢别人前面的活。
  // countAttempt=false 用于这条乐观路径：当场失败不算一次重试预算（仍要还租约）。
  const claimWork = (roomId, { now = Date.now(), leaseMs = 60_000, id = null, countAttempt = true } = {}) => {
    const row = id === null
      ? db.prepare(
        `SELECT id, room_id, round_id, kind, payload, attempts, max_attempts, created_at FROM work_item WHERE room_id = ? AND status = '${S.pending}' AND available_at <= ? ORDER BY available_at, seq LIMIT 1`,
      ).get(roomId, now)
      : db.prepare(
        `SELECT id, room_id, round_id, kind, payload, attempts, max_attempts, created_at FROM work_item WHERE id = ? AND room_id = ? AND status = '${S.pending}' AND available_at <= ?`,
      ).get(id, roomId, now)
    if (row === undefined) return null
    // 每次领取一个唯一租约；完成/失败/推迟都要带着它，晚到的旧处理器改不动新一次尝试。
    const leaseToken = randomUUID()
    const bump = countAttempt === true ? 1 : 0
    const claimed = db.prepare(
      `UPDATE work_item SET status = '${S.leased}', lease_until = ?, lease_token = ?, attempts = attempts + ?, updated_at = ? WHERE id = ? AND status = '${S.pending}'`,
    ).run(now + leaseMs, leaseToken, bump, now, row.id)
    return claimed.changes > 0 ? {
      id: row.id,
      roomId: row.room_id,
      roundId: row.round_id,
      kind: row.kind,
      payload: JSON.parse(row.payload),
      attempts: Number(row.attempts) + bump,
      maxAttempts: row.max_attempts,
      createdAt: row.created_at,
      leaseToken,
    } : null
  }

  const fenced = () => ({ changes: 0, fenced: true, dead: false })

  const completeWork = (id, { leaseToken = null } = {}) => {
    if (typeof leaseToken !== 'string' || leaseToken === '') return fenced()
    return db.prepare(
      `UPDATE work_item SET status = '${S.done}', lease_until = NULL, lease_token = NULL, last_error = NULL, updated_at = ? WHERE id = ? AND status = '${S.leased}' AND lease_token = ?`,
    ).run(Date.now(), id, leaseToken)
  }

  const failWork = (id, error = '', { leaseToken = null } = {}) => {
    if (typeof leaseToken !== 'string' || leaseToken === '') return fenced()
    const row = db.prepare('SELECT attempts, max_attempts, status, lease_token FROM work_item WHERE id = ?').get(id)
    if (row === undefined) return null
    if (row.status !== S.leased || row.lease_token !== leaseToken) return fenced()
    const attempts = Number(row.attempts) || 0
    if (attempts >= (Number(row.max_attempts) || 3)) {
      const result = db.prepare(
        `UPDATE work_item SET status = '${S.failed}', lease_until = NULL, lease_token = NULL, dedupe_key = NULL, last_error = ?, updated_at = ? WHERE id = ? AND status = '${S.leased}' AND lease_token = ?`,
      ).run(String(error).slice(0, 500), Date.now(), id, leaseToken)
      return { ...result, dead: result.changes > 0, attempts }
    }
    const delay = Math.min(1000 * 2 ** attempts, 300_000)
    const result = db.prepare(
      `UPDATE work_item SET status = '${S.pending}', lease_until = NULL, lease_token = NULL, available_at = ?, last_error = ?, updated_at = ? WHERE id = ? AND status = '${S.leased}' AND lease_token = ?`,
    ).run(Date.now() + delay, String(error).slice(0, 500), Date.now(), id, leaseToken)
    return { ...result, dead: false }
  }

  // 还没轮到、不是失败：把手上的活放回队列，换个到点时间，不许算一次尝试。
  // 带租约时只允许当前这一次尝试推迟，避免旧处理器把新一次尝试的租约抢走。
  const deferWork = (id, { availableAt = Date.now(), now = Date.now(), leaseToken = null } = {}) => {
    const tokenGuard = typeof leaseToken === 'string' && leaseToken !== '' ? ' AND lease_token = ?' : ''
    const params = [Number(availableAt), now, id, ...(tokenGuard === '' ? [] : [leaseToken])]
    return db.prepare(
      `UPDATE work_item SET status = '${S.pending}', lease_until = NULL, lease_token = NULL, available_at = ?, updated_at = ? WHERE id = ? AND status = '${S.leased}'${tokenGuard}`,
    ).run(...params)
  }

  const reclaimWork = ({ now = Date.now() } = {}) => {
    // 先把真正到期的死信原子地标成 failed，返回的就是会写进房间的那几条；
    // 不会再出现“报了死信，其实处理器刚刚完成”的旧窗口。
    const dead = db.prepare(
      `UPDATE work_item SET status = '${S.failed}', lease_until = NULL, lease_token = NULL, dedupe_key = NULL, updated_at = ?
       WHERE status = '${S.leased}' AND lease_until IS NOT NULL AND lease_until <= ? AND attempts >= max_attempts
       RETURNING id, room_id, kind, payload, attempts, last_error`,
    ).all(now, now)
    const result = db.prepare(
      `UPDATE work_item SET status = '${S.pending}', lease_until = NULL, lease_token = NULL, available_at = ?, updated_at = ? WHERE status = '${S.leased}' AND lease_until IS NOT NULL AND lease_until <= ?`,
    ).run(now, now, now)
    return { changes: dead.length + Number(result.changes), dead }
  }

  const readWork = (roomId, { status = null } = {}) => {
    const where = ['room_id = ?']
    const params = [roomId]
    if (status !== null) { where.push('status = ?'); params.push(status) }
    return db.prepare(`SELECT id, room_id, round_id, kind, payload, status, attempts, max_attempts, available_at, lease_until, dedupe_key, last_error, created_at, updated_at FROM work_item WHERE ${where.join(' AND ')} ORDER BY seq`)
      .all(...params).map(row => ({ ...row, payload: JSON.parse(row.payload) }))
  }

  const cancelWork = id => db.prepare(
    `UPDATE work_item SET status = '${S.cancelled}', lease_until = NULL, lease_token = NULL, updated_at = ? WHERE id = ? AND status IN ('${S.pending}', '${S.leased}')`,
  ).run(Date.now(), id)

  // 收尾的作业记录没有回放价值：每个房间只留最近 keep 条，别让它无限长。
  const pruneWorkItems = (roomId, { keep = 500 } = {}) => {
    const size = Math.max(0, Number(keep) || 0)
    return Number(db.prepare(
      `DELETE FROM work_item WHERE room_id = ? AND status IN ('${S.done}', '${S.cancelled}') AND id NOT IN (
         SELECT id FROM work_item WHERE room_id = ? ORDER BY seq DESC LIMIT ?
       )`,
    ).run(roomId, roomId, size).changes)
  }

  return { enqueueWork, claimWork, completeWork, failWork, deferWork, reclaimWork, readWork, cancelWork, pruneWorkItems }
}
