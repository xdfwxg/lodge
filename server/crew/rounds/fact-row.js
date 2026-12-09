// room_event 行到事实的形状：读事实和从事实重建投影必须看到同一份字段。
export const factOfRow = row => ({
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
