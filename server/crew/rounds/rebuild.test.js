import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore } from '../store.js'
import { rebuildRoundProjections } from './rebuild.js'

const contract = revision => ({
  outcomes: [{
    id: 'c1',
    statement: revision === 1 ? '保留 CJK' : '保留 CJK 扩展区',
    observable: '㐀 → 㐀',
    acceptance: { kind: 'evidence', examples: [{ input: '㐀', expect: '㐀' }] },
  }],
  boundaries: ['只改 src/slug.js'],
  nonGoals: [],
  assumptions: [],
})

const withStore = fn => {
  const root = mkdtempSync(join(tmpdir(), 'lodge-rebuild-'))
  const store = createStore({ dataDir: root })
  try {
    store.writeRoom({ id: 'room-1', roomType: 'studio', state: 'active', activeRoundId: 'round-1' })
    store.writeWorkRound({
      id: 'round-1', roomId: 'room-1', ordinal: 1, status: 'active',
      plan: { done: ['保留 CJK'], stages: [{ title: '实现' }] },
      stages: [{ title: '实现' }],
    })
    return fn(store)
  } finally {
    store.db.close()
    rmSync(root, { recursive: true, force: true })
  }
}

test('projections can be deleted and rebuilt from the fact log alone', () => withStore(store => {
  const first = { revision: 1, hash: 'sha256:v1', parentHash: '', contract: contract(1), changes: [], by: 'planner' }
  const second = { revision: 2, hash: 'sha256:v2', parentHash: 'sha256:v1', contract: contract(2), changes: [{ op: 'change', clauseId: 'c1', fields: ['statement'] }], by: 'planner' }
  const obligation = {
    id: 'obl-execute-1', kind: 'execute', semanticKey: 'execute:1:实现', stage: 1, ownerMemberId: 'worker',
    attempt: 1, parentObligationId: null, state: 'open', contractRevision: 2, planRevision: 1,
  }
  store.appendFacts({
    roomId: 'room-1', roundId: 'round-1', actor: 'planner',
    facts: [
      { type: 'contract.proposed', payload: first },
      { type: 'contract.approved', payload: { ...first, approvedBy: 'you', approvedAt: 100 } },
      { type: 'contract.amended', payload: second },
      { type: 'baseline', payload: { head: 'abc', dirtyFiles: ['.env'], dirtyStatus: ' D .env', capturedAt: 1 } },
      { type: 'obligation.created', payload: { obligation } },
      { type: 'ncr.opened', payload: { ncr: { id: 'ncr-1', obligationId: 'obl-execute-1', clauseIds: ['c1'], status: 'open', contractRevision: 2 } } },
    ],
  })
  const before = store.readWorkRound('round-1')
  const beforeRows = {
    revisions: store.db.prepare('SELECT revision, hash, parent_hash FROM contract_revision WHERE room_id = ? ORDER BY revision').all('room-1'),
    obligations: store.db.prepare('SELECT id, state FROM work_obligation WHERE room_id = ?').all('room-1'),
    ncr: store.db.prepare('SELECT id, status FROM ncr WHERE room_id = ?').all('room-1'),
  }

  // 把投影全部弄坏：表清空、轮次字段删掉；日志不动。
  store.db.prepare('DELETE FROM contract_revision WHERE room_id = ?').run('room-1')
  store.db.prepare('DELETE FROM work_obligation WHERE room_id = ?').run('room-1')
  store.db.prepare('DELETE FROM ncr WHERE room_id = ?').run('room-1')
  store.db.prepare("UPDATE work_round SET payload = json_remove(payload, '$.plan.contract', '$.obligations', '$.contractRevision', '$.planRevision', '$.baseline') WHERE id = ?").run('round-1')

  const rebuilt = rebuildRoundProjections({ db: store.db, roomId: 'room-1', roundId: 'round-1' })
  assert.equal(rebuilt.facts, 6)
  assert.equal(rebuilt.revisions, 2)
  assert.equal(rebuilt.obligations, 1)
  assert.equal(rebuilt.ncr, 1)

  const after = store.readWorkRound('round-1')
  assert.equal(after.contractRevision, before.contractRevision)
  assert.equal(after.planRevision, before.planRevision)
  assert.deepEqual(after.plan.contract, before.plan.contract)
  assert.deepEqual(after.obligations, before.obligations)
  assert.deepEqual(after.baseline, before.baseline)
  assert.deepEqual(
    store.db.prepare('SELECT revision, hash, parent_hash FROM contract_revision WHERE room_id = ? ORDER BY revision').all('room-1'),
    beforeRows.revisions,
  )
  assert.deepEqual(store.db.prepare('SELECT id, state FROM work_obligation WHERE room_id = ?').all('room-1'), beforeRows.obligations)
  assert.deepEqual(store.db.prepare('SELECT id, status FROM ncr WHERE room_id = ?').all('room-1'), beforeRows.ncr)
}))

test('completion facts rebuild the delivered round from the log alone', () => withStore(store => {
  const obligation = {
    id: 'obl-execute-1', kind: 'execute', semanticKey: 'execute:1:实现', stage: 1, ownerMemberId: 'worker',
    attempt: 1, parentObligationId: null, state: 'open', contractRevision: 1, planRevision: 1,
  }
  const snapshot = {
    contractRevision: 1,
    contractHash: 'sha256:v1',
    clauses: [{ id: 'c1', passed: true, stages: [1] }],
    stages: [],
  }
  store.appendFacts({
    roomId: 'room-1', roundId: 'round-1', actor: 'platform',
    facts: [
      { type: 'obligation.created', payload: { obligation } },
      { type: 'obligation.completed', payload: { obligationId: obligation.id, state: 'completed' } },
      { type: 'delivery.snapshot', payload: snapshot },
    ],
  })
  const before = store.readWorkRound('round-1')
  assert.equal(before.obligations[0].state, 'completed')
  assert.deepEqual(before.deliverySnapshot, snapshot)

  // 投影弄坏，日志不动：义务收口和交付快照必须能长回来。
  store.db.prepare("UPDATE work_round SET payload = json_remove(payload, '$.obligations', '$.deliverySnapshot') WHERE id = 'round-1'").run()
  store.db.prepare('DELETE FROM work_obligation WHERE room_id = ?').run('room-1')
  const rebuilt = rebuildRoundProjections({ db: store.db, roomId: 'room-1', roundId: 'round-1' })
  assert.equal(rebuilt.facts, 3)

  const after = store.readWorkRound('round-1')
  assert.deepEqual(after.obligations, before.obligations)
  assert.deepEqual(after.deliverySnapshot, before.deliverySnapshot)
  assert.equal(store.db.prepare('SELECT state FROM work_obligation WHERE id = ?').get(obligation.id).state, 'completed')
}))

test('rebuilding twice is the same projection', () => withStore(store => {
  store.appendFacts({
    roomId: 'room-1', roundId: 'round-1',
    facts: [{ type: 'baseline', payload: { head: 'abc', dirtyFiles: [], dirtyStatus: '', capturedAt: 1 } }],
  })
  rebuildRoundProjections({ db: store.db, roomId: 'room-1', roundId: 'round-1' })
  const once = store.readWorkRound('round-1')
  rebuildRoundProjections({ db: store.db, roomId: 'room-1', roundId: 'round-1' })
  const twice = store.readWorkRound('round-1')
  assert.deepEqual(twice.baseline, once.baseline)
  assert.deepEqual(twice.plan, once.plan)
}))
