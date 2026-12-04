import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createStore } from '../store.js'
import { createFactsStore } from './facts.js'

const withStore = fn => {
  const root = mkdtempSync(join(tmpdir(), 'lodge-facts-'))
  const store = createStore({ dataDir: root })
  try {
    store.writeRoom({ id: 'room-1', roomType: 'studio', state: 'active', activeRoundId: 'round-1' })
    store.writeWorkRound({ id: 'round-1', roomId: 'room-1', ordinal: 1, status: 'planning', stages: [], plan: {} })
    return fn(store)
  } finally {
    store.db.close()
    rmSync(root, { recursive: true, force: true })
  }
}

const contract = {
  outcomes: [{ id: 'c1', statement: '保留 CJK', observable: '㐀 → 㐀', acceptance: { kind: 'evidence', examples: [{ input: '㐀', expect: '㐀' }] } }],
  boundaries: ['只改 src/slug.js'],
  nonGoals: [],
  assumptions: [],
}

test('facts and effects commit together and project the contract revision', () => withStore(store => {
  const result = store.appendFacts({
    roomId: 'room-1',
    roundId: 'round-1',
    actor: 'planner',
    facts: [{
      type: 'contract.proposed',
      idempotencyKey: 'contract:round-1:1',
      payload: { revision: 1, hash: 'sha256:abc', contract, changes: [], by: 'planner' },
    }],
    effects: [{ kind: 'studio.dispatch', dedupeKey: 'obl:x:1:dispatch', payload: { obligationId: 'obl:x' } }],
  })
  assert.equal(result.facts.length, 1)
  assert.equal(result.effects.length, 1)
  const revision = store.db.prepare('SELECT revision, hash, payload FROM contract_revision WHERE room_id = ?').get('room-1')
  assert.equal(revision.revision, 1)
  assert.equal(revision.hash, 'sha256:abc')
  const round = store.readWorkRound('round-1')
  assert.equal(round.contractRevision, 1)
  assert.equal(round.plan.contract.revision, 1)
  assert.equal(round.plan.contract.hash, 'sha256:abc')
  const queued = store.db.prepare('SELECT kind, status FROM work_item WHERE room_id = ?').get('room-1')
  assert.equal(queued.kind, 'studio.dispatch')
  assert.equal(queued.status, 'pending')
}))

test('a contract amendment projects its impact surface', () => withStore(store => {
  const changes = [{ op: 'change', clauseId: 'c1', fields: ['acceptance'] }]
  const impact = { clauses: ['c1'], stages: [1], obligations: ['obl-exec-1'], invalidatedChecks: ['c1'] }
  store.appendFacts({
    roomId: 'room-1',
    roundId: 'round-1',
    facts: [{
      type: 'contract.amended',
      idempotencyKey: 'contract:round-1:2:amended',
      payload: { revision: 2, hash: 'sha256:def', parentHash: 'sha256:abc', contract, changes, impact },
    }],
  })
  const round = store.readWorkRound('round-1')
  assert.equal(round.contractRevision, 2)
  assert.deepEqual(round.plan.contract.changes, changes)
  assert.deepEqual(round.plan.contract.impact, impact)
}))

test('the same fact and effect are not written twice', () => withStore(store => {
  const options = {
    roomId: 'room-1',
    roundId: 'round-1',
    facts: [{ type: 'contract.proposed', idempotencyKey: 'contract:round-1:1', payload: { revision: 1, hash: 'sha256:abc', contract } }],
    effects: [{ kind: 'studio.dispatch', dedupeKey: 'obl:x:1:dispatch' }],
  }
  store.appendFacts(options)
  const second = store.appendFacts(options)
  assert.equal(second.facts.length, 0, '重复事实不落第二行')
  assert.equal(second.effects.length, 0, '重复效果不落第二项')
  const count = store.db.prepare('SELECT COUNT(*) AS n FROM room_event WHERE room_id = ?').get('room-1').n
  assert.equal(count, 1)
}))

test('obligations and NCR project into their read models', () => withStore(store => {
  const obligation = {
    id: 'obl-exec-1',
    semanticKey: 'execute:stage-1:package-1',
    kind: 'execute',
    stage: 1,
    attempt: 1,
    ownerMemberId: 'worker',
    state: 'open',
    contractRevision: 1,
    planRevision: 1,
  }
  store.appendFacts({
    roomId: 'room-1',
    roundId: 'round-1',
    facts: [{ type: 'obligation.created', payload: { obligation } }],
  })
  const row = store.db.prepare('SELECT kind, owner_member_id, state FROM work_obligation WHERE id = ?').get('obl-exec-1')
  assert.deepEqual({ ...row }, { kind: 'execute', owner_member_id: 'worker', state: 'open' })
  assert.equal(store.readWorkRound('round-1').obligations.length, 1)

  store.appendFacts({
    roomId: 'room-1',
    roundId: 'round-1',
    facts: [{
      type: 'ncr.opened',
      payload: {
        ncr: {
          id: 'ncr-1', obligationId: 'obl-exec-1', evidenceId: 'ev-1', verdictId: 'v-1',
          clauseIds: ['c1'], status: 'open', contractRevision: 1,
        },
      },
    }],
  })
  const ncr = store.db.prepare('SELECT status, clause_ids FROM ncr WHERE id = ?').get('ncr-1')
  assert.equal(ncr.status, 'open')
  assert.deepEqual(JSON.parse(ncr.clause_ids), ['c1'])
}))

test('a failed projection rolls the fact and effect back', () => withStore(store => {
  assert.throws(() => store.appendFacts({
    roomId: 'room-1',
    roundId: 'round-1',
    facts: [{ type: 'contract.proposed', payload: { revision: 1, hash: 'sha256:abc', contract } }],
    effects: [{ kind: 'studio.dispatch', dedupeKey: 'obl:x:1:dispatch' }],
    project: () => { throw new Error('投影坏了') },
  }), /投影坏了/)
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM room_event WHERE room_id = ?').get('room-1').n, 0)
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM work_item WHERE room_id = ?').get('room-1').n, 0)
}))

test('writeFacts refuses to run outside the caller transaction', () => {
  const db = new DatabaseSync(':memory:')
  try {
    const facts = createFactsStore({ db, enqueueWork: () => null })
    assert.throws(
      () => facts.writeFacts({ roomId: 'room-1', facts: [{ type: 'baseline', payload: { head: 'abc' } }] }),
      /必须在调用方的事务里/,
    )
    db.exec('CREATE TABLE room_event (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, room_id TEXT NOT NULL, round_id TEXT, actor TEXT, type TEXT NOT NULL, payload TEXT NOT NULL, idempotency_key TEXT, v INTEGER NOT NULL DEFAULT 1, at INTEGER NOT NULL)')
    db.exec('BEGIN IMMEDIATE')
    const stored = facts.writeFacts({ roomId: 'room-1', facts: [{ type: 'baseline', payload: { head: 'abc' } }] })
    db.exec('ROLLBACK')
    assert.equal(stored.length, 1)
    assert.equal(stored[0].type, 'baseline')
  } finally {
    db.close()
  }
})
