// 从事实日志重建投影：只在迁移过的域上做（合同、义务、NCR、基线）。
// 这是事件溯源的硬门槛——删掉投影，日志必须还能长回同一个读模型。
import { createRoundProjector } from './project.js'
import { PROJECTED_FACT_TYPES } from './facts-schema.js'

const parseFact = row => ({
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
})

export const rebuildRoundProjections = ({ db, roomId, roundId }) => {
  if (typeof roomId !== 'string' || roomId === '' || typeof roundId !== 'string' || roundId === '') return null
  db.exec('BEGIN IMMEDIATE')
  try {
    const row = db.prepare('SELECT payload, version FROM work_round WHERE id = ? AND room_id = ?').get(roundId, roomId)
    if (row === undefined) {
      db.exec('ROLLBACK')
      return null
    }
    const round = JSON.parse(row.payload)
    const plan = round.plan !== null && typeof round.plan === 'object' ? { ...round.plan } : round.plan
    if (plan !== null && typeof plan === 'object') delete plan.contract
    round.plan = plan
    round.obligations = []
    delete round.contractRevision
    delete round.planRevision
    delete round.baseline
    delete round.deliverySnapshot
    round.version = Number(row.version) + 1
    round.updatedAt = Date.now()
    db.prepare(
      'UPDATE work_round SET project_id = ?, ordinal = ?, status = ?, payload = ?, version = ?, updated_at = ? WHERE id = ? AND version = ?',
    ).run(
      round.projectId ?? null, round.ordinal ?? 1, round.status ?? 'planning',
      JSON.stringify(round), round.version, round.updatedAt, roundId, row.version,
    )
    db.prepare('DELETE FROM contract_revision WHERE room_id = ? AND round_id = ?').run(roomId, roundId)
    db.prepare('DELETE FROM work_obligation WHERE room_id = ? AND round_id = ?').run(roomId, roundId)
    db.prepare('DELETE FROM ncr WHERE room_id = ? AND round_id = ?').run(roomId, roundId)

    const facts = db.prepare(
      'SELECT seq, id, room_id, round_id, actor, type, payload, idempotency_key, v, at FROM room_event WHERE room_id = ? AND round_id = ? ORDER BY seq',
    ).all(roomId, roundId).map(parseFact).filter(fact => PROJECTED_FACT_TYPES.has(fact.type))
    createRoundProjector({ db })({ roomId, roundId, facts })
    db.exec('COMMIT')
    return {
      facts: facts.length,
      revisions: Number(db.prepare('SELECT COUNT(*) AS n FROM contract_revision WHERE room_id = ? AND round_id = ?').get(roomId, roundId).n),
      obligations: Number(db.prepare('SELECT COUNT(*) AS n FROM work_obligation WHERE room_id = ? AND round_id = ?').get(roomId, roundId).n),
      ncr: Number(db.prepare('SELECT COUNT(*) AS n FROM ncr WHERE room_id = ? AND round_id = ?').get(roomId, roundId).n),
    }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
