// 轮次事实的唯一写入口：事实和效果同事务，投影在事务内按事实更新只读模型。
// 投影必须是不开事务的纯 SQL 写法；需要走 updateRoom/updateRound 的路径不在这里。
import { randomUUID } from 'node:crypto'
import { factVersionOf } from '../rounds/facts-schema.js'

export const createFactsStore = ({ db, enqueueWork }) => {
  const readFacts = (roomId, { roundId = null, type = '', limit = 5000 } = {}) => {
    const where = ['room_id = ?']
    const args = [roomId]
    if (typeof roundId === 'string' && roundId !== '') {
      where.push('round_id = ?')
      args.push(roundId)
    }
    if (typeof type === 'string' && type !== '') {
      where.push('type = ?')
      args.push(type)
    }
    args.push(Math.max(1, Number(limit) || 5000))
    return db.prepare(
      `SELECT seq, id, room_id, round_id, actor, type, payload, idempotency_key, v, at FROM room_event WHERE ${where.join(' AND ')} ORDER BY seq LIMIT ?`,
    ).all(...args).map(row => ({
      seq: Number(row.seq),
      id: row.id,
      roomId: row.room_id,
      roundId: row.round_id,
      actor: row.actor,
      type: row.type,
      payload: JSON.parse(row.payload),
      idempotencyKey: row.idempotency_key,
      v: Number(row.v),
      at: Number(row.at),
    }))
  }

  const appendFacts = ({
    roomId,
    roundId = null,
    actor = 'system',
    facts = [],
    effects = [],
    project = null,
  } = {}) => {
    if (typeof roomId !== 'string' || roomId === '') throw new Error('事实缺少房间')
    const list = Array.isArray(facts) ? facts.filter(Boolean) : []
    const jobs = Array.isArray(effects) ? effects.filter(Boolean) : []
    if (list.length === 0 && jobs.length === 0) return { facts: [], effects: [] }

    db.exec('BEGIN IMMEDIATE')
    try {
      const stored = []
      for (const fact of list) {
        if (typeof fact.type !== 'string' || fact.type === '') throw new Error('事实缺少类型')
        const id = fact.id ?? randomUUID()
        const payload = JSON.stringify(fact.payload ?? {})
        const idempotencyKey = fact.idempotencyKey ?? null
        const row = {
          id,
          roomId,
          roundId,
          actor,
          type: fact.type,
          payload,
          idempotencyKey,
          v: Number.isInteger(fact.v) ? fact.v : factVersionOf(fact.type),
          at: Number.isFinite(fact.at) ? fact.at : Date.now(),
        }
        const result = db.prepare(
          'INSERT OR IGNORE INTO room_event (id, room_id, round_id, actor, type, payload, idempotency_key, v, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        ).run(row.id, row.roomId, row.roundId, row.actor, row.type, row.payload, row.idempotencyKey, row.v, row.at)
        if (Number(result.changes) > 0) stored.push({ ...row, payload: fact.payload ?? {} })
      }
      const queued = []
      for (const effect of jobs) {
        const queuedItem = enqueueWork({
          roomId,
          roundId,
          kind: effect.kind,
          payload: effect.payload ?? {},
          dedupeKey: effect.dedupeKey ?? null,
          availableAt: effect.availableAt ?? Date.now(),
          maxAttempts: effect.maxAttempts ?? 3,
        })
        if (queuedItem !== null) queued.push(queuedItem)
      }
      // 投影在同一事务里，只能做 SQL；它只读事实，不写事实。
      if (typeof project === 'function' && stored.length > 0) project({ roomId, roundId, facts: stored })
      db.exec('COMMIT')
      return { facts: stored, effects: queued }
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  const latestFactSeq = roomId => Number(
    db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM room_event WHERE room_id = ?').get(roomId)?.seq ?? 0,
  )

  return { appendFacts, readFacts, latestFactSeq }
}
