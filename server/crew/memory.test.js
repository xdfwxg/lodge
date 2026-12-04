import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createRoomMemory, memoryKeyFor } from './memory.js'

const room = over => ({
  id: 'room-1',
  name: '发布说明',
  goal: '补一版发布说明',
  sourceRepo: '/workspace/project',
  completedAt: 100,
  completedCommit: 'abc123',
  stages: [{ title: '写说明', state: 'passed' }],
  ...over,
})

const withStore = fn => {
  const root = mkdtempSync(join(tmpdir(), 'lodge-memory-'))
  try {
    return fn(createRoomMemory({ root }), root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('a completed room appends one read-only record per workspace', () => withStore((memory, root) => {
  const messages = [
    { kind: 'verdict', text: 'PASS', meta: {
      pass: true,
      reason: '符合目标',
      judgment: {
        version: 1,
        type: 'verdict',
        decision: 'pass',
        reason: '符合目标',
        findings: [],
        actionRequired: '',
        stage: 0,
        evidenceId: null,
        actorId: 'verifier',
        rejectTo: null,
        at: 0,
        source: 'text',
      },
    } },
    { kind: 'conclusion', text: '已交付：补一版发布说明' },
    { kind: 'evidence', meta: { changedFiles: ['RELEASE.md', 'RELEASE.md', '.crew/x'] } },
  ]
  const result = memory.appendRoom({ room: room(), messages })
  assert.equal(result.ok, true)
  assert.equal(memory.appendRoom({ room: room(), messages }).duplicate, true)
  const entries = memory.list({ room: room() })
  assert.equal(entries.length, 1)
  assert.equal(entries[0].goal, '补一版发布说明')
  assert.equal(entries[0].conclusion, '符合目标')
  assert.equal(entries[0].verdict.reason, '符合目标')
  assert.deepEqual(entries[0].files, ['RELEASE.md', '.crew/x'])
  assert.equal(entries[0].commit, 'abc123')
  assert.equal(entries[0].commitSource, 'room')
  assert.equal(entries[0].status, 'draft')
  const file = join(root, `${memoryKeyFor(room())}.jsonl`)
  assert.equal(readFileSync(file, 'utf8').trim().split('\n').length, 1)
}))

test('a delivered contract is kept in memory and shared after approval', () => withStore(memory => {
  const contract = {
    revision: 2,
    hash: 'sha256:abc',
    outcomes: [{
      id: 'c1',
      statement: '保留 CJK',
      observable: '㐀 → 㐀',
      acceptance: { kind: 'evidence', examples: [{ input: '㐀', expect: '㐀' }] },
    }],
    boundaries: ['只改 src/a.js'],
    nonGoals: [],
    assumptions: [],
  }
  const delivered = room({ plan: { contract } })
  memory.appendRoom({ room: delivered, messages: [{ kind: 'conclusion', text: '已交付' }] })
  // 草稿不跨房复用。
  assert.deepEqual(memory.shared({ room: delivered }), [])
  memory.review({ room: delivered, memoryId: delivered.id, decision: 'approve' })
  const shared = memory.shared({ room: delivered })
  assert.equal(shared.length, 1)
  assert.equal(shared[0].contract.revision, 2)
  assert.equal(shared[0].contract.outcomes[0].id, 'c1')
  assert.equal(shared[0].contract.outcomes[0].acceptance.examples[0].expect, '㐀')
}))

test('memory keeps pointers, not secrets or env files', () => withStore((memory, root) => {
  memory.appendRoom({ room: room(), messages: [
    { kind: 'conclusion', text: '已交付，token=super-secret-value' },
    { kind: 'evidence', meta: { changedFiles: ['.env', '.env.local', 'src/a.js'] } },
  ] })
  const [entry] = memory.list({ room: room() })
  assert.deepEqual(entry.files, ['src/a.js'])
  assert.doesNotMatch(JSON.stringify(entry), /super-secret-value/)
  const file = join(root, `${memoryKeyFor(room())}.jsonl`)
  assert.doesNotMatch(readFileSync(file, 'utf8'), /super-secret-value/)
}))

test('the record keeps the last two rejection reasons for the next room', () => withStore(memory => {
  const reject = (stage, reason) => ({ kind: 'verdict', text: 'REJECT', meta: {
    stage,
    pass: false,
    reason,
    judgment: {
      version: 1,
      type: 'verdict',
      decision: 'reject',
      reason,
      findings: [],
      actionRequired: '',
      stage,
      evidenceId: null,
      actorId: 'verifier',
      rejectTo: null,
      at: 0,
      source: 'text',
    },
  } })
  memory.appendRoom({ room: room(), messages: [
    reject(0, '按钮没有加载态'),
    reject(0, '导出图片是空的'),
    reject(1, '文件名没带版本号'),
  ] })
  const [entry] = memory.list({ room: room() })
  assert.deepEqual(entry.rejections, [
    { stage: 0, reason: '导出图片是空的' },
    { stage: 1, reason: '文件名没带版本号' },
  ])
}))

test('a long Chinese record with rejections still fits', () => withStore(memory => {
  const longGoal = '把设置页的保存流程补完整，'.repeat(35)
  const longReason = '刷新后设置丢失，按钮状态也没有恢复。'.repeat(10)
  const messages = [
    { kind: 'verdict', text: 'REJECT', meta: { stage: 0, pass: false, reason: longReason } },
    { kind: 'conclusion', text: '已交付' },
  ]
  const result = memory.appendRoom({ room: room({ goal: longGoal }), messages })
  assert.equal(result.ok, true, result.reason)
  const [entry] = memory.list({ room: room() })
  assert.equal(entry.rejections.length, 1)
  assert.equal(entry.rejections[0].reason.length <= 301, true)
}))

test('only approved entries are shared with new rooms', () => withStore(memory => {
  memory.appendRoom({ room: room(), messages: [{ kind: 'verdict', text: 'PASS', meta: {
      pass: true,
      reason: '符合目标',
      judgment: {
        version: 1,
        type: 'verdict',
        decision: 'pass',
        reason: '符合目标',
        findings: [],
        actionRequired: '',
        stage: 0,
        evidenceId: null,
        actorId: 'verifier',
        rejectTo: null,
        at: 0,
        source: 'text',
      },
    } }] })
  assert.deepEqual(memory.shared({ room: room() }), [])
  const approved = memory.review({ room: room(), memoryId: 'room-1', decision: 'approve' })
  assert.equal(approved.ok, true)
  assert.equal(approved.entries[0].status, 'approved')
  const shared = memory.shared({ sourceRepo: '/workspace/project' })
  assert.equal(shared.length, 1)
  assert.equal(shared[0].goal, '补一版发布说明')
  const rejected = memory.review({ room: room(), memoryId: 'room-1', decision: 'reject' })
  assert.equal(rejected.entries[0].status, 'rejected')
  assert.deepEqual(memory.shared({ room: room() }), [])
}))

test('approved rejection reasons travel with shared memory', () => withStore(memory => {
  memory.appendRoom({ room: room(), messages: [
    { kind: 'verdict', text: 'REJECT', meta: { stage: 0, pass: false, reason: '图区圆角没改' } },
    { kind: 'verdict', text: 'PASS', meta: { stage: 0, pass: true, reason: '改好了' } },
  ] })
  memory.review({ room: room(), memoryId: 'room-1', decision: 'approve' })
  const [entry] = memory.shared({ sourceRepo: '/workspace/project' })
  assert.deepEqual(entry.rejections, [{ stage: 0, reason: '图区圆角没改' }])
}))

test('a deleted entry leaves the list and is never shared', () => withStore(memory => {
  memory.appendRoom({ room: room(), messages: [] })
  memory.review({ room: room(), memoryId: 'room-1', decision: 'approve' })
  assert.equal(memory.shared({ room: room() }).length, 1)
  memory.review({ room: room(), memoryId: 'room-1', decision: 'delete' })
  assert.deepEqual(memory.list({ room: room() }), [])
  assert.deepEqual(memory.shared({ room: room() }), [])
}))

test('reviewing a missing entry or an unknown decision is refused', () => withStore(memory => {
  assert.equal(memory.review({ room: room(), memoryId: 'missing', decision: 'approve' }).ok, false)
  memory.appendRoom({ room: room(), messages: [] })
  assert.equal(memory.review({ room: room(), memoryId: 'room-1', decision: 'maybe' }).reason, 'invalid')
}))

test('a room without a recorded commit keeps the workspace head it was written at', () => withStore(memory => {
  const result = memory.appendRoom({ room: room({ completedCommit: undefined, workspaceHead: 'head-9' }), messages: [] })
  assert.equal(result.ok, true)
  const entry = memory.list({ room: room() })[0]
  assert.equal(entry.commit, 'head-9')
  assert.equal(entry.commitSource, 'workspace-head')
}))

test('demos and rooms without a workspace do not write memory', () => withStore(memory => {
  assert.equal(memory.appendRoom({ room: room({ demo: true }) }).ok, false)
  assert.equal(memory.appendRoom({ room: room({ sourceRepo: '', repoPath: '' }) }).ok, false)
}))

test('a full workspace stops appending instead of growing forever', () => withStore(memory => {
  for (let index = 0; index < 200; index += 1) {
    const result = memory.appendRoom({ room: room({ id: `room-${index}` }), messages: [] })
    assert.equal(result.ok, true, result.reason)
  }
  const blocked = memory.appendRoom({ room: room({ id: 'room-over' }), messages: [] })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.reason, 'limit')
}))

test('workspaces do not see each other’s memory', () => withStore(memory => {
  memory.appendRoom({ room: room({ id: 'room-a', sourceRepo: '/workspace/a' }), messages: [] })
  memory.appendRoom({ room: room({ id: 'room-b', sourceRepo: '/workspace/b' }), messages: [] })
  memory.review({ room: room({ id: 'room-a', sourceRepo: '/workspace/a' }), memoryId: 'room-a', decision: 'approve' })

  assert.deepEqual(memory.shared({ sourceRepo: '/workspace/a' }).map(entry => entry.roomId), ['room-a'])
  assert.deepEqual(memory.shared({ sourceRepo: '/workspace/b' }), [])
  // 面板只列这间房自己的记录：文件按工作区分，记录按房分。
  assert.equal(memory.list({ room: room({ id: 'room-a', sourceRepo: '/workspace/a' }) }).length, 1)
  assert.equal(memory.list({ room: room({ id: 'room-b', sourceRepo: '/workspace/b' }) }).length, 1)
  assert.equal(memory.list({ room: room({ id: 'room-c', sourceRepo: '/workspace/a' }) }).length, 0)
}))

test('shared memory keeps only the newest approved entries within the limit', () => withStore(memory => {
  for (let index = 0; index < 5; index += 1) {
    const current = room({ id: `room-${index}`, completedAt: index })
    memory.appendRoom({ room: current, messages: [{ kind: 'conclusion', text: `结论 ${index}` }] })
    memory.review({ room: current, memoryId: current.id, decision: 'approve' })
  }
  assert.deepEqual(
    memory.shared({ room: room(), limit: 2 }).map(entry => entry.roomId),
    ['room-4', 'room-3'],
  )
  // 未审核的草稿永远不共享，即使它更新。
  const draft = room({ id: 'room-draft', completedAt: 99 })
  memory.appendRoom({ room: draft, messages: [{ kind: 'conclusion', text: '还没审' }] })
  assert.deepEqual(memory.shared({ room: room(), limit: 2 }).map(entry => entry.roomId), ['room-4', 'room-3'])
}))

test('the last verdict decides the remembered conclusion', () => withStore(memory => {
  const verdict = (decision, reason) => ({ kind: 'verdict', text: decision === 'pass' ? 'PASS' : 'REJECT', meta: {
    pass: decision === 'pass',
    reason,
    stage: 0,
    judgment: {
      version: 1,
      type: 'verdict',
      decision,
      reason,
      findings: [],
      actionRequired: '',
      stage: 0,
      evidenceId: null,
      actorId: 'verifier',
      rejectTo: null,
      at: 0,
      source: 'text',
    },
  } })
  memory.appendRoom({ room: room(), messages: [
    verdict('reject', '第一次没过'),
    verdict('pass', '第二次通过'),
    { kind: 'conclusion', text: '旧结论不应覆盖判定' },
  ] })
  const [entry] = memory.list({ room: room() })
  assert.equal(entry.conclusion, '第二次通过')
  assert.deepEqual(entry.rejections, [{ stage: 0, reason: '第一次没过' }])
  assert.equal(entry.verdict.pass, true)
}))

test('key and certificate files never become memory pointers', () => withStore(memory => {
  memory.appendRoom({ room: room(), messages: [
    { kind: 'evidence', meta: { changedFiles: ['deploy/app.pem', 'deploy/id_rsa.key', 'src/a.js'] } },
  ] })
  const [entry] = memory.list({ room: room() })
  assert.deepEqual(entry.files, ['src/a.js'])
}))

test('deleting a memory rewrites the file instead of leaving a tombstone', () => withStore((memory, root) => {
  memory.appendRoom({ room: room(), messages: [] })
  memory.review({ room: room(), memoryId: 'room-1', decision: 'delete' })
  const file = join(root, `${memoryKeyFor(room())}.jsonl`)
  assert.doesNotMatch(readFileSync(file, 'utf8'), /room-1/, '记忆的正文不能在磁盘上留着')
  assert.deepEqual(memory.list({ room: room() }), [])
}))

test('deleting a room removes only its own memory record', () => withStore((memory, root) => {
  memory.appendRoom({ room: room({ id: 'room-a' }), messages: [] })
  memory.appendRoom({ room: room({ id: 'room-b' }), messages: [] })
  memory.removeRoom({ room: room({ id: 'room-a' }) })
  assert.deepEqual(memory.list({ room: room({ id: 'room-a' }) }), [])
  assert.equal(memory.list({ room: room({ id: 'room-b' }) }).length, 1)
  void root
}))
