// 轮次事实的投影：只读事实、写只读模型，不开事务。
// 由 appendFacts 在同一个事务里调用；任何需要 updateRoom/updateRound 的写路径都不能放进来。
const readRoundRow = (db, roundId) => db.prepare('SELECT payload, version FROM work_round WHERE id = ?').get(roundId)

const writeRound = (db, row, round, seq = null) => {
  round.version = Number(row.version) + 1
  round.updatedAt = Date.now()
  db.prepare(
    'UPDATE work_round SET project_id = ?, ordinal = ?, status = ?, payload = ?, version = ?, updated_at = ? WHERE id = ? AND version = ?',
  ).run(
    round.projectId ?? null, round.ordinal ?? 1, round.status ?? 'planning',
    JSON.stringify(round), round.version, round.updatedAt, round.id, row.version,
  )
  if (Number.isInteger(seq) && seq > 0) {
    db.prepare('UPDATE work_round SET applied_seq = ? WHERE id = ? AND applied_seq < ?').run(seq, round.id, seq)
  }
  return round
}

const projectContract = (db, { roundId, fact }) => {
  const row = readRoundRow(db, roundId)
  if (row === undefined) return
  const round = JSON.parse(row.payload)
  const contract = fact.payload?.contract ?? null
  const revision = Number(fact.payload?.revision)
  if (contract === null || !Number.isInteger(revision)) return
  db.prepare(
    'INSERT OR REPLACE INTO contract_revision (room_id, round_id, revision, hash, parent_hash, payload, approved_by, approved_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    fact.roomId, roundId, revision, String(fact.payload?.hash ?? ''), fact.payload?.parentHash ?? null,
    JSON.stringify(fact.payload ?? {}), fact.payload?.approvedBy ?? null, Number(fact.payload?.approvedAt) || null, fact.at,
  )
  round.plan = {
    ...(round.plan ?? {}),
    contract: {
      ...contract,
      revision,
      hash: fact.payload?.hash ?? '',
      parentHash: fact.payload?.parentHash ?? '',
      changes: Array.isArray(fact.payload?.changes) ? fact.payload.changes : [],
      ...(fact.payload?.impact === null || typeof fact.payload?.impact !== 'object'
        ? {}
        : { impact: fact.payload.impact }),
      ...(fact.payload?.approvedBy === undefined ? {} : { approvedBy: fact.payload.approvedBy }),
      ...(fact.payload?.approvedAt === undefined ? {} : { approvedAt: fact.payload.approvedAt }),
      ...(typeof fact.payload?.by === 'string' && fact.payload.by !== '' ? { proposedBy: fact.payload.by } : {}),
      ...(typeof fact.payload?.reason === 'string' && fact.payload.reason !== '' ? { reason: fact.payload.reason } : {}),
    },
  }
  round.contractRevision = revision
  round.planRevision = Number.isInteger(fact.payload?.planRevision) ? fact.payload.planRevision : round.planRevision
  writeRound(db, row, round, fact.seq)
}

const projectObligation = (db, { roundId, fact }) => {
  const row = readRoundRow(db, roundId)
  if (row === undefined) return
  const round = JSON.parse(row.payload)
  const value = fact.payload?.obligation ?? null
  const id = value?.id ?? fact.payload?.obligationId ?? ''
  if (typeof id !== 'string' || id === '') return
  const current = Array.isArray(round.obligations) ? round.obligations : []
  const next = current.some(item => item?.id === id)
    ? current.map(item => (item?.id === id ? { ...item, ...(value ?? {}), ...(fact.payload?.state === undefined ? {} : { state: fact.payload.state }) } : item))
    : [...current, { ...(value ?? {}), ...(fact.payload?.state === undefined ? {} : { state: fact.payload.state }) }]
  round.obligations = next
  if (value !== null && typeof value === 'object') {
    db.prepare(
      'INSERT OR REPLACE INTO work_obligation (id, room_id, round_id, semantic_key, kind, stage, attempt, parent_obligation_id, owner_member_id, state, contract_revision, plan_revision, payload, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      id, fact.roomId, roundId, String(value.semanticKey ?? ''), String(value.kind ?? ''), value.stage ?? null,
      Number(value.attempt) || 1, value.parentObligationId ?? null, value.ownerMemberId ?? null,
      String(value.state ?? fact.payload?.state ?? 'open'), Number(value.contractRevision) || null,
      Number(value.planRevision) || null, JSON.stringify(value), fact.at, fact.at,
    )
  } else if (typeof fact.payload?.state === 'string') {
    db.prepare('UPDATE work_obligation SET state = ?, updated_at = ? WHERE id = ? AND room_id = ?')
      .run(fact.payload.state, fact.at, id, fact.roomId)
    const row = db.prepare('SELECT payload FROM work_obligation WHERE id = ?').get(id)
    if (row !== undefined) {
      const stored = JSON.parse(row.payload)
      stored.state = fact.payload.state
      db.prepare('UPDATE work_obligation SET payload = ? WHERE id = ?').run(JSON.stringify(stored), id)
    }
  }
  writeRound(db, row, round, fact.seq)
}

const projectNcr = (db, { roundId, fact }) => {
  const value = fact.payload?.ncr ?? null
  const id = value?.id ?? fact.payload?.ncrId ?? ''
  if (typeof id !== 'string' || id === '') return
  const row = db.prepare('SELECT payload FROM ncr WHERE id = ?').get(id)
  const before = row === undefined ? {} : JSON.parse(row.payload)
  const next = { ...before, ...(value ?? {}), ...(fact.payload?.status === undefined ? {} : { status: fact.payload.status }) }
  db.prepare(
    'INSERT OR REPLACE INTO ncr (id, room_id, round_id, obligation_id, assignment_id, evidence_id, verdict_id, contract_revision, view_hash, clause_ids, status, payload, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    id, fact.roomId, roundId, next.obligationId ?? null, next.assignmentId ?? null, next.evidenceId ?? null,
    next.verdictId ?? null, Number(next.contractRevision) || null, next.viewHash ?? null,
    JSON.stringify(Array.isArray(next.clauseIds) ? next.clauseIds : []), String(next.status ?? 'open'),
    JSON.stringify(next), fact.at,
  )
}

export const createRoundProjector = ({ db }) => ({ roomId, roundId, facts }) => {
  if (typeof roundId !== 'string' || roundId === '') return
  for (const fact of Array.isArray(facts) ? facts : []) {
    if (fact.type === 'contract.proposed' || fact.type === 'contract.approved' || fact.type === 'contract.amended') {
      projectContract(db, { roomId, roundId, fact })
      continue
    }
    if (fact.type.startsWith('obligation.')) {
      projectObligation(db, { roomId, roundId, fact })
      continue
    }
    if (fact.type === 'ncr.opened' || fact.type === 'ncr.closed') {
      projectNcr(db, { roomId, roundId, fact })
      continue
    }
    if (fact.type === 'baseline') {
      const row = readRoundRow(db, roundId)
      if (row === undefined) continue
      const round = JSON.parse(row.payload)
      round.baseline = fact.payload ?? null
      round.startHead = fact.payload?.head ?? round.startHead ?? null
      writeRound(db, row, round, fact.seq)
      continue
    }
    if (fact.type === 'delivery.snapshot') {
      const row = readRoundRow(db, roundId)
      if (row === undefined) continue
      const round = JSON.parse(row.payload)
      round.deliverySnapshot = fact.payload ?? null
      writeRound(db, row, round, fact.seq)
    }
  }
}
