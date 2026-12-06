import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { createStore, SCHEMA_VERSION } from './store.js'

test('an old work_item table gains the lease token column on open', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'crew-store-migrate-'))
  try {
    const old = new DatabaseSync(join(dataDir, 'crew.db'))
    old.exec(`
      CREATE TABLE work_item (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        room_id TEXT NOT NULL,
        round_id TEXT,
        kind TEXT NOT NULL,
        payload TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 3,
        available_at INTEGER NOT NULL,
        lease_until INTEGER,
        dedupe_key TEXT,
        last_error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      PRAGMA user_version = ${SCHEMA_VERSION};
    `)
    old.close()
    const store = createStore({ dataDir })
    try {
      const columns = store.db.prepare('PRAGMA table_info(work_item)').all().map(column => column.name)
      assert.ok(columns.includes('lease_token'))
      const queued = store.enqueueWork({ roomId: 'r1', kind: 'approval', availableAt: 0 })
      const claimed = store.claimWork('r1')
      assert.ok(claimed.leaseToken)
      assert.equal(store.completeWork(claimed.id, { leaseToken: claimed.leaseToken }).changes, 1)
      assert.equal(store.readWork('r1')[0].status, 'done')
      assert.ok(queued)
    } finally {
      store.db.close()
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('an old work_round table gains goal_id before the goal index is built', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'crew-store-goal-migrate-'))
  try {
    const old = new DatabaseSync(join(dataDir, 'crew.db'))
    old.exec(`
      CREATE TABLE work_round (
        id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        project_id TEXT,
        ordinal INTEGER NOT NULL,
        status TEXT NOT NULL,
        payload TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        applied_seq INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      PRAGMA user_version = ${SCHEMA_VERSION};
    `)
    old.close()
    const store = createStore({ dataDir })
    try {
      const columns = store.db.prepare('PRAGMA table_info(work_round)').all().map(column => column.name)
      assert.ok(columns.includes('goal_id'))
      const indexes = store.db.prepare('PRAGMA index_list(work_round)').all().map(index => index.name)
      assert.ok(indexes.includes('work_round_goal'))
    } finally {
      store.db.close()
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('a store opened without a database reports a fresh start', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'crew-store-fresh-'))
  try {
    const first = createStore({ dataDir })
    assert.equal(first.fresh, true)
    first.db.close()
    const second = createStore({ dataDir })
    assert.equal(second.fresh, false)
    second.db.close()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('room updates are versioned inside a transaction and write events', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'crew-store-'))
  const repo = mkdtempSync(join(tmpdir(), 'crew-repo-'))
  const store = createStore({ dataDir })
  try {
    store.writeRoom({ id: 'r1', name: 'R', goal: 'g', repoPath: repo, state: 'active', stages: [], members: [] })
    assert.equal(store.readRoom('r1').version, 1)

    const paused = store.updateRoom('r1', room => {
      room.state = 'paused'
      return { events: [{ type: 'room.state', payload: { state: 'paused' } }] }
    })
    assert.equal(paused.state, 'paused')
    assert.equal(store.readRoom('r1').version, 2)
    assert.equal(store.readEvents('r1').length, 1)
    assert.equal(store.readEvents('r1')[0].type, 'room.state')

    assert.equal(store.updateRoom('r1', () => null), null)
    assert.equal(store.readRoom('r1').version, 2)

    store.appendMessage('r1', { kind: 'system', text: 'hello' })
    store.appendMessage('r1', { kind: 'system', text: 'two' })
    store.appendMessage('r1', { kind: 'system', text: 'three' })
    assert.deepEqual(store.readRecentMessages('r1', 2).map(message => message.text), ['two', 'three'])
    assert.equal(store.maxMessageSeq('r1'), store.readMessages('r1').at(-1).seq)
    const transcript = join(repo, '.crew', 'rooms', 'r1', 'transcript.jsonl')
    assert.equal(existsSync(transcript), true)
    assert.match(readFileSync(transcript, 'utf8'), /hello/)
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(repo, { recursive: true, force: true })
  }
})

test('the current user is one global profile that survives a reopen', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'crew-profile-'))
  try {
    const first = createStore({ dataDir })
    assert.deepEqual(first.readProfile(), { name: '', avatar: null, updatedAt: null })
    first.writeProfile({ name: '千寻', avatar: 'data:image/jpeg;base64,abc' })
    assert.equal(first.readProfile().name, '千寻')
    first.db.close()

    const second = createStore({ dataDir })
    assert.equal(second.readProfile().name, '千寻')
    assert.equal(second.readProfile().avatar, 'data:image/jpeg;base64,abc')
    second.writeProfile({ name: '阿洛', avatar: null })
    assert.equal(second.readProfile().name, '阿洛')
    second.db.close()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('activity steps and audit events keep only the recent window', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'crew-retention-'))
  const repo = mkdtempSync(join(tmpdir(), 'crew-retention-repo-'))
  const store = createStore({ dataDir })
  try {
    store.writeRoom({ id: 'r1', kind: 'room', name: 'R', goal: 'g', state: 'active', repoPath: repo, stages: [], members: [] })
    for (const text of ['one', 'two', 'three']) {
      store.appendMessage('r1', { kind: 'activity', text })
    }
    store.appendMessage('r1', { kind: 'chat', text: 'keep me' })
    assert.equal(store.pruneActivityMessages('r1', { keep: 1 }), 2)
    assert.deepEqual(store.readMessages('r1').filter(message => message.kind === 'activity').map(message => message.text), ['three'])
    assert.equal(store.readMessages('r1').some(message => message.text === 'keep me'), true)
    for (let index = 0; index < 3; index += 1) store.appendEvent('r1', `room.test.${index}`, {})
    assert.equal(store.pruneEvents('r1', { keep: 1 }), 2)
    assert.equal(store.readEvents('r1').length, 1)
  } finally {
    store.db.close()
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(repo, { recursive: true, force: true })
  }
})

test('an event with an identity is recorded once, however many subscriptions report it', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'crew-event-key-'))
  const store = createStore({ dataDir })
  try {
    store.writeRoom({ id: 'r1', kind: 'room', name: 'R', goal: 'g', state: 'active', stages: [], members: [] })
    const first = store.appendEvent('r1', 'base.gap', { reason: 'resumed:false' }, { idempotencyKey: 'base.gap:s:9' })
    const again = store.appendEvent('r1', 'base.gap', { reason: 'resumed:false' }, { idempotencyKey: 'base.gap:s:9' })
    assert.ok(first !== null)
    assert.equal(again, null, '同一次缺口只记一条')
    // 别的房间、别的缺口各记各的。
    store.writeRoom({ id: 'r2', kind: 'room', name: 'R2', goal: 'g', state: 'active', stages: [], members: [] })
    store.appendEvent('r2', 'base.gap', { reason: 'resumed:false' }, { idempotencyKey: 'base.gap:s:9' })
    store.appendEvent('r1', 'base.gap', { reason: 'resumed:false' }, { idempotencyKey: 'base.gap:s:10' })
    assert.equal(store.readEvents('r1').filter(event => event.type === 'base.gap').length, 2)
    assert.equal(store.readEvents('r2').filter(event => event.type === 'base.gap').length, 1)
    // 不带身份的事件照旧每次都记。
    store.appendEvent('r1', 'base.gap', {})
    store.appendEvent('r1', 'base.gap', {})
    assert.equal(store.readEvents('r1').filter(event => event.type === 'base.gap').length, 4)
  } finally {
    store.db.close()
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('deleting a room removes its messages and events but keeps other rooms', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'crew-delete-store-'))
  const repo = mkdtempSync(join(tmpdir(), 'crew-delete-repo-'))
  const store = createStore({ dataDir })
  try {
    store.writeRoom({ id: 'r1', name: 'R1', goal: 'g', repoPath: repo, state: 'complete', stages: [], members: [] })
    store.writeRoom({ id: 'r2', name: 'R2', goal: 'g', repoPath: repo, state: 'complete', stages: [], members: [] })
    store.appendMessage('r1', { kind: 'system', text: 'hello' })
    store.appendEvent('r1', 'room.conclusion', {})
    store.enqueueWork({ roomId: 'r1', kind: 'run', payload: {} })
    store.enqueueWork({ roomId: 'r1', kind: 'run', availableAt: Date.now() + 60_000 })
    store.appendMessage('r2', { kind: 'system', text: 'keep me' })

    assert.equal(store.deleteRoom('r1'), true)
    assert.equal(store.readRoom('r1'), null)
    assert.deepEqual(store.readMessages('r1'), [])
    assert.deepEqual(store.readEvents('r1'), [])
    assert.deepEqual(store.readWork('r1'), [])
    assert.equal(store.readRoom('r2').id, 'r2')
    assert.equal(store.readMessages('r2').length, 1)
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(repo, { recursive: true, force: true })
  }
})

test('a message id cannot move to another room', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'crew-message-scope-'))
  const repo = mkdtempSync(join(tmpdir(), 'crew-message-scope-repo-'))
  const store = createStore({ dataDir })
  try {
    store.writeRoom({ id: 'r1', name: 'R1', goal: 'g', repoPath: repo, state: 'active', stages: [], members: [] })
    store.writeRoom({ id: 'r2', name: 'R2', goal: 'g', repoPath: repo, state: 'active', stages: [], members: [] })
    const stored = store.appendMessage('r1', { kind: 'system', text: 'mine' })
    assert.equal(store.upsertMessage({ ...stored, roomId: 'r2', text: 'not mine' }), null)
    assert.equal(store.readMessages('r1')[0].text, 'mine')
    assert.deepEqual(store.readMessages('r2'), [])
  } finally {
    store.db.close()
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(repo, { recursive: true, force: true })
  }
})

test('room events are mirrored into the room repo for handoff', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'crew-event-store-'))
  const repo = mkdtempSync(join(tmpdir(), 'crew-event-repo-'))
  const store = createStore({ dataDir })
  try {
    store.writeRoom({ id: 'r1', name: 'R', goal: 'g', repoPath: repo, state: 'active', stages: [], members: [] })
    store.appendEvent('r1', 'room.created', { seats: 1 })
    const log = join(repo, '.crew', 'rooms', 'r1', 'events.jsonl')
    assert.equal(existsSync(log), true)
    const events = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    assert.equal(events.at(-1).type, 'room.created')
    assert.deepEqual(events.at(-1).payload, { seats: 1 })
    assert.equal(events.at(-1).roomId, 'r1')
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(repo, { recursive: true, force: true })
  }
})

test('a failed event mirror does not reverse the committed event', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'crew-mirror-store-'))
  const parent = mkdtempSync(join(tmpdir(), 'crew-mirror-parent-'))
  const notADir = join(parent, 'not-a-repo-dir')
  writeFileSync(notADir, 'file')
  const store = createStore({ dataDir })
  try {
    store.writeRoom({ id: 'r1', name: 'R', goal: 'g', repoPath: notADir, state: 'active', stages: [], members: [] })
    assert.doesNotThrow(() => store.appendEvent('r1', 'room.created', { seats: 1 }))
    assert.equal(store.readEvents('r1').length, 1)
    assert.equal(store.readEvents('r1')[0].type, 'room.created')
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(parent, { recursive: true, force: true })
  }
})

test('a failed message mirror does not lose the message', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'crew-mirror-msg-'))
  const parent = mkdtempSync(join(tmpdir(), 'crew-mirror-msg-parent-'))
  const notADir = join(parent, 'not-a-repo-dir')
  writeFileSync(notADir, 'file')
  const store = createStore({ dataDir })
  try {
    store.writeRoom({ id: 'r1', name: 'R', goal: 'g', repoPath: notADir, state: 'active', stages: [], members: [] })
    const stored = store.appendMessage('r1', { kind: 'chat', authorId: 'you', text: '还在' })
    assert.equal(stored.text, '还在')
    assert.deepEqual(store.readMessages('r1').map(message => message.text), ['还在'])
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(parent, { recursive: true, force: true })
  }
})

test('result evidence is read from the message stream, turn reports are not', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'crew-ledger-store-'))
  const repo = mkdtempSync(join(tmpdir(), 'crew-ledger-repo-'))
  const store = createStore({ dataDir })
  try {
    store.writeRoom({ id: 'r1', name: 'R', goal: 'g', repoPath: repo, state: 'active', stages: [], members: [] })
    const command = store.appendMessage('r1', {
      kind: 'evidence',
      authorId: 'system',
      text: 'result ok',
      meta: { kind: 'result', stage: 1, diff: 'D', files: ['a.js'] },
    })
    const manual = store.appendMessage('r1', {
      kind: 'evidence',
      authorId: 'worker',
      text: 'artifact ready',
      meta: { kind: 'result', stage: 1, repoPath: repo },
    })
    store.appendMessage('r1', {
      kind: 'evidence',
      authorId: 'worker',
      text: 'self report',
      meta: { kind: 'turn', stage: 1, turnId: 't1' },
    })
    const evidence = store.readEvidence('r1')
    assert.deepEqual(evidence.map(item => item.id), [command.id, manual.id])
    assert.equal(evidence.some(item => item.meta?.kind === 'turn'), false)
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(repo, { recursive: true, force: true })
  }
})

test('assignments page by cursor and prune only terminal rows', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'crew-assignment-store-'))
  const store = createStore({ dataDir })
  try {
    for (let at = 1; at <= 5; at += 1) {
      store.writeAssignment({
        id: `as-${at}`,
        roomId: 'r1',
        stageIndex: 0,
        closedAt: at,
        closeReason: 'passed',
        createdAt: at,
        updatedAt: at,
      })
    }
    store.writeAssignment({
      id: 'as-open',
      roomId: 'r1',
      stageIndex: 0,
      createdAt: 6,
      updatedAt: 6,
    })
    assert.deepEqual(store.readAssignments('r1', { limit: 2 }).map(item => item.id), ['as-5', 'as-open'])
    assert.deepEqual(store.readAssignments('r1', { limit: 2, before: 'as-5' }).map(item => item.id), ['as-3', 'as-4'])
    assert.equal(store.pruneAssignments('r1', { keep: 2 }), 3)
    assert.deepEqual(store.readAssignments('r1').map(item => item.id), ['as-4', 'as-5', 'as-open'])
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('a completed work item is not replayed by a repeated enqueue', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'crew-work-done-'))
  const store = createStore({ dataDir })
  try {
    store.enqueueWork({ id: 'done-1', roomId: 'r1', kind: 'approval', availableAt: 0 })
    const claimed = store.claimWork('r1')
    assert.equal(claimed.id, 'done-1')
    assert.equal(store.completeWork('done-1').changes, 0, 'without the lease token nothing is completed')
    store.completeWork('done-1', { leaseToken: claimed.leaseToken })
    assert.equal(store.enqueueWork({ id: 'done-1', roomId: 'r1', kind: 'approval', availableAt: 0 }), null)
    assert.equal(store.claimWork('r1'), null)
  } finally {
    store.db.close()
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('a late worker from an old lease cannot finish or fail the retried item', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'crew-work-fence-'))
  const store = createStore({ dataDir })
  try {
    store.enqueueWork({ id: 'w', roomId: 'r1', kind: 'chat.round', availableAt: 0, maxAttempts: 3 })
    const first = store.claimWork('r1', { now: 1_000, leaseMs: 10 })
    assert.equal(store.reclaimWork({ now: 2_000 }).changes, 1)
    const second = store.claimWork('r1', { now: 3_000, leaseMs: 10 })
    assert.notEqual(first.leaseToken, second.leaseToken)

    const lateComplete = store.completeWork('w', { leaseToken: first.leaseToken })
    assert.equal(lateComplete.changes, 0)
    const lateFail = store.failWork('w', 'old attempt', { leaseToken: first.leaseToken })
    assert.equal(lateFail.fenced, true)
    const lateDefer = store.deferWork('w', { availableAt: 4_000, leaseToken: first.leaseToken })
    assert.equal(lateDefer.changes, 0)
    assert.equal(store.readWork('r1')[0].status, 'leased', 'the current attempt still owns the lease')

    assert.equal(store.completeWork('w').changes, 0, 'no token, no completion')
    assert.equal(store.completeWork('w', { leaseToken: second.leaseToken }).changes, 1)
    assert.equal(store.readWork('r1')[0].status, 'done')
  } finally {
    store.db.close()
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('a dead item frees its dedupe key for the same intent to retry', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'crew-work-dedupe-dead-'))
  const store = createStore({ dataDir })
  try {
    store.enqueueWork({ id: 'email:1', roomId: 'r1', kind: 'email.send', dedupeKey: 'email:1', availableAt: 0, maxAttempts: 1 })
    const first = store.claimWork('r1')
    const failed = store.failWork(first.id, 'smtp down', { leaseToken: first.leaseToken })
    assert.equal(failed.dead, true)
    assert.equal(store.readWork('r1').find(item => item.id === 'email:1').dedupe_key, null)

    const again = store.enqueueWork({ id: 'email:1', roomId: 'r1', kind: 'email.send', dedupeKey: 'email:1', availableAt: 0, maxAttempts: 1 })
    assert.notEqual(again, null)
    const claimed = store.claimWork('r1')
    assert.equal(claimed.id, 'email:1')
    store.completeWork(claimed.id, { leaseToken: claimed.leaseToken })

    // 完成后的 key 继续挡重复：同一封邮件不能因为历史行删掉就再发一次。
    assert.equal(store.enqueueWork({ id: 'email:1', roomId: 'r1', kind: 'email.send', dedupeKey: 'email:1', availableAt: 0 }), null)
  } finally {
    store.db.close()
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('a reclaimed dead item frees its dedupe key for a new attempt', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'crew-work-dedupe-reclaim-'))
  const store = createStore({ dataDir })
  try {
    store.enqueueWork({ id: 'dispatch:1', roomId: 'r1', kind: 'studio.dispatch', dedupeKey: 'dispatch:1', availableAt: 0, maxAttempts: 1 })
    store.claimWork('r1', { now: 1_000, leaseMs: 10 })
    assert.equal(store.reclaimWork({ now: 2_000 }).dead.length, 1)
    const again = store.enqueueWork({ id: 'dispatch:2', roomId: 'r1', kind: 'studio.dispatch', dedupeKey: 'dispatch:1', availableAt: 0 })
    assert.notEqual(again, null)
  } finally {
    store.db.close()
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('work items dedupe and timers survive a reopen', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'crew-work-store-'))
  let store = createStore({ dataDir })
  try {
    const first = store.enqueueWork({ roomId: 'r1', kind: 'approval', dedupeKey: 'timer:1', payload: { approvalId: 'a1' } })
    assert.notEqual(first, null)
    assert.equal(store.enqueueWork({ roomId: 'r1', kind: 'approval', dedupeKey: 'timer:1' }), null)
    const claimed = store.claimWork('r1')
    assert.equal(claimed.id, first.id)
    assert.equal(store.claimWork('r1'), null)
    store.completeWork(claimed.id, { leaseToken: claimed.leaseToken })

    store.enqueueWork({ id: 'timer-1', roomId: 'r1', kind: 'approval', availableAt: Date.now() - 1, payload: { approvalId: 'a1' } })
    store.cancelWork('timer-1')
    store.enqueueWork({ id: 'timer-1', roomId: 'r1', kind: 'approval', availableAt: Date.now() - 1, payload: { approvalId: 'a1' } })
    store.db.close()
    store = createStore({ dataDir })
    const timer = store.claimWork('r1')
    assert.equal(timer.id, 'timer-1')
    assert.equal(timer.kind, 'approval')
    store.completeWork(timer.id, { leaseToken: timer.leaseToken })
    assert.equal(store.claimWork('r1'), null)
  } finally {
    store.db.close()
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('room history search finds words, stays in its room and skips tool noise', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'crew-search-'))
  const repo = mkdtempSync(join(tmpdir(), 'crew-search-repo-'))
  const store = createStore({ dataDir })
  try {
    store.writeRoom({ id: 'r1', name: 'R1', goal: 'g', repoPath: repo, state: 'active', stages: [], members: [] })
    store.writeRoom({ id: 'r2', name: 'R2', goal: 'g', repoPath: repo, state: 'active', stages: [], members: [] })
    store.appendMessage('r1', { kind: 'conclusion', authorId: 'you', text: '上次为什么选拼音方案：跨平台，不用换输入法。' })
    store.appendMessage('r1', { kind: 'activity', authorId: 'worker', text: 'Bash', meta: { action: 'exec' } })
    store.appendMessage('r2', { kind: 'chat', authorId: 'you', text: '拼音方案在另一个房间。' })
    const hits = store.searchMessages('r1', '为什么 拼音')
    assert.equal(hits.length, 1)
    assert.match(hits[0].text, /为什么选拼音/)
    assert.equal(store.searchMessages('r1', 'Bash').length, 0)
    const short = store.searchMessages('r2', '拼音')
    assert.equal(short.length, 1)
    assert.match(short[0].text, /另一个房间/)
    assert.equal(store.searchMessages('r1', '拼音', { before: 1 }).length, 0)
  } finally {
    store.db.close()
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(repo, { recursive: true, force: true })
  }
})


test('the studio state guard records violations at the single write entry', () => {
  // 这一条验的是影子路径：默认或外部环境是 strict 时，这里显式回到影子。
  const saved = process.env.LODGE_STATE_GUARD
  process.env.LODGE_STATE_GUARD = 'shadow'
  const dataDir = mkdtempSync(join(tmpdir(), 'crew-store-guard-'))
  const repo = mkdtempSync(join(tmpdir(), 'crew-repo-guard-'))
  const store = createStore({
    dataDir,
    roundGuard: ({ room }) => ({ violations: room.name === 'bad' ? ['名字不能是 bad'] : [], drift: [] }),
  })
  try {
    store.writeRoom({ id: 'r1', roomType: 'studio', name: 'ok', goal: 'g', repoPath: repo, state: 'active', stages: [], members: [] })
    store.updateRoom('r1', room => { room.name = 'bad'; return { events: [] } })
    const events = store.readEvents('r1')
    assert.ok(events.some(event => event.type === 'state.violation' && event.payload.violations.includes('名字不能是 bad')))
  } finally {
    if (saved === undefined) delete process.env.LODGE_STATE_GUARD
    else process.env.LODGE_STATE_GUARD = saved
    store.db.close()
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(repo, { recursive: true, force: true })
  }
})

test('the sample room is a fixture: the strict guard does not judge demo rooms', () => {
  const saved = process.env.LODGE_STATE_GUARD
  const dataDir = mkdtempSync(join(tmpdir(), 'crew-store-demo-'))
  const repo = mkdtempSync(join(tmpdir(), 'crew-repo-demo-'))
  const store = createStore({
    dataDir,
    roundGuard: ({ room }) => ({ violations: room.name === 'bad' ? ['名字不能是 bad'] : [], drift: [] }),
  })
  process.env.LODGE_STATE_GUARD = 'strict'
  try {
    // 示例房首次创建和「归档后恢复」都会写它；这条路径不能因为样例状态被拦下。
    store.writeRoom({ id: 'demo', roomType: 'studio', demo: true, name: '示例', goal: 'g', repoPath: repo, state: 'idle', stages: [], members: [] })
    const restored = store.updateRoom('demo', room => { room.archivedAt = null; return { events: [] } })
    assert.equal(restored?.id, 'demo')
    // 真实房间仍然是严格的：同一个守卫、同一份形状，非示例就会被拦。
    store.writeRoom({ id: 'real', roomType: 'studio', name: 'ok', goal: 'g', repoPath: repo, state: 'active', stages: [], members: [] })
    assert.throws(() => store.updateRoom('real', room => { room.name = 'bad'; return { events: [] } }), /状态不变量被破坏/)
  } finally {
    if (saved === undefined) delete process.env.LODGE_STATE_GUARD
    else process.env.LODGE_STATE_GUARD = saved
    store.db.close()
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(repo, { recursive: true, force: true })
  }
})

test('a strict guard refuses the write instead of recording it', () => {
  const saved = process.env.LODGE_STATE_GUARD
  const dataDir = mkdtempSync(join(tmpdir(), 'crew-store-strict-'))
  const repo = mkdtempSync(join(tmpdir(), 'crew-repo-strict-'))
  const store = createStore({
    dataDir,
    roundGuard: ({ room }) => ({ violations: room.name === 'bad' ? ['名字不能是 bad'] : [], drift: [] }),
  })
  process.env.LODGE_STATE_GUARD = 'strict'
  try {
    store.writeRoom({ id: 'r1', roomType: 'studio', name: 'ok', goal: 'g', repoPath: repo, state: 'active', stages: [], members: [] })
    assert.throws(() => store.updateRoom('r1', room => { room.name = 'bad'; return { events: [] } }), /状态不变量被破坏/)
    assert.equal(store.readRoom('r1').name, 'ok')
  } finally {
    if (saved === undefined) delete process.env.LODGE_STATE_GUARD
    else process.env.LODGE_STATE_GUARD = saved
    store.db.close()
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(repo, { recursive: true, force: true })
  }
})

test('deleting a room leaves nothing behind, and every table has an owner', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'lodge-purge-'))
  const store = createStore({ dataDir })
  try {
    // 表清单是门禁：新增一张按房间存的表，必须现在就决定它归删房流程还是明确不归它。
    const HANDLED = new Set([
      'messages', 'message_fts', 'assignment', 'work_round', 'goal', 'room_event', 'work_item', 'room', 'project', 'frame_claim',
      'contract_revision', 'work_obligation', 'ncr',
    ])
    const NOT_ROOM_SCOPED = new Set(['profile'])
    const tables = store.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name)
    const unknown = tables.filter(name => !HANDLED.has(name) && !NOT_ROOM_SCOPED.has(name) && !name.startsWith('message_fts_') && name !== 'sqlite_sequence')
    assert.deepEqual(unknown, [], `新表要决定删房时怎么处理：${unknown.join('、')}`)

    // 一间房的项目只被它自己的轮次引用：删房时项目跟着走。
    const write = (id, payload) => store.db.prepare('INSERT INTO room (id, payload, version) VALUES (?, ?, 1)').run(id, JSON.stringify(payload))
    write('room-x', { id: 'room-x', kind: 'room', name: 'x', state: 'active', stages: [] })
    write('room-y', { id: 'room-y', kind: 'room', name: 'y', state: 'active', stages: [] })
    store.writeProject({ id: 'project-x', name: 'x', northStar: 'x' })
    store.writeProject({ id: 'project-shared', name: 's', northStar: 's' })
    store.writeWorkRound({ id: 'round-x', roomId: 'room-x', projectId: 'project-x', ordinal: 1, status: 'completed' })
    store.writeWorkRound({ id: 'round-y', roomId: 'room-y', projectId: 'project-shared', ordinal: 1, status: 'completed' })
    store.writeWorkRound({ id: 'round-y2', roomId: 'room-y', projectId: 'project-shared', ordinal: 2, status: 'completed' })
    assert.deepEqual(store.projectsOfRoom('room-x'), ['project-x'])
    assert.equal(store.deleteRoom('room-x'), true)
    const left = store.db.prepare('SELECT id FROM project ORDER BY id').all().map(row => row.id)
    assert.deepEqual(left, ['project-shared'], '空的房间项目跟着删；还有人用的项目留着')
  } finally {
    store.db.close()
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('a frame claim survives a restart, so a replayed turn cannot run twice', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'lodge-claim-'))
  try {
    const first = createStore({ dataDir })
    assert.equal(first.claimFrame('room-1', 'turn:t1'), true)
    assert.equal(first.claimFrame('room-1', 'turn:t1'), false)
    first.db.close()
    // “重启”：同一份库的新实例。
    const second = createStore({ dataDir })
    assert.equal(second.claimFrame('room-1', 'turn:t1'), false, '凭证在库里，重启后仍然算处理过')
    assert.equal(second.claimFrame('room-1', 'turn:t2'), true)
    assert.equal(second.claimFrame('room-2', 'turn:t1'), true, '凭证按房间分')
    second.db.close()
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})
