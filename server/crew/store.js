import * as log from './log.js'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { appendEventLog } from './room-repo.js'
import { ROUND_FIELDS } from '../../shared/work-round.js'
import { ROUND_STATUS } from '../../shared/states.js'
import { createWorkStore } from './store/work.js'
import { createRoundLifecycleStore, createRoundStore } from './store/rounds.js'
import { createProjectStore } from './store/projects.js'
import { createGoalStore } from './store/goals.js'
import { createAssignmentStore } from './store/assignments.js'
import { createTimelineStore } from './store/timeline.js'
import { createFactsStore } from './store/facts.js'
import { createRoundProjector } from './rounds/project.js'
import { previousDeliveryOf } from './rounds/record.js'

export const SCHEMA_VERSION = 10

// 房间历史的全文索引：三字滑窗对中文有效，英文按词也能命中。
const MESSAGE_FTS_SQL = `
  CREATE VIRTUAL TABLE IF NOT EXISTS message_fts USING fts5(
    text,
    room_id UNINDEXED,
    message_id UNINDEXED,
    author_id UNINDEXED,
    ts UNINDEXED,
    tokenize='trigram'
  );
`

const SCHEMA_SQL = `
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS room (id TEXT PRIMARY KEY, payload TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE IF NOT EXISTS messages (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    room_id TEXT NOT NULL,
    work_round_id TEXT,
    payload TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS messages_room_round ON messages(room_id, work_round_id, seq);
  CREATE INDEX IF NOT EXISTS messages_room_seq ON messages(room_id, seq);
  -- 基座幂等键是热路径：流式收口和回显对账不再全量读房间消息。
  CREATE INDEX IF NOT EXISTS messages_meta_base ON messages(room_id, json_extract(payload, '$.meta.baseId')) WHERE json_extract(payload, '$.meta.baseId') IS NOT NULL;
  CREATE INDEX IF NOT EXISTS messages_meta_send ON messages(room_id, json_extract(payload, '$.meta.sendId')) WHERE json_extract(payload, '$.meta.sendId') IS NOT NULL;
  CREATE TABLE IF NOT EXISTS profile (id INTEGER PRIMARY KEY CHECK (id = 1), payload TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS assignment (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    work_round_id TEXT,
    stage INTEGER NOT NULL,
    obligation_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    payload TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS assignment_room ON assignment(room_id, created_at);
  CREATE INDEX IF NOT EXISTS assignment_round_stage ON assignment(room_id, work_round_id, stage, created_at);
  CREATE TABLE IF NOT EXISTS project (
    id TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS project_updated ON project(updated_at);
  CREATE TABLE IF NOT EXISTS work_round (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    project_id TEXT,
    goal_id TEXT,
    ordinal INTEGER NOT NULL,
    status TEXT NOT NULL,
    payload TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    applied_seq INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS work_round_room ON work_round(room_id, ordinal);
  CREATE INDEX IF NOT EXISTS work_round_project ON work_round(project_id, updated_at);
  -- 目标是读模型：身份/标题落表，状态由 work_round 投影，不存第二份状态。
  CREATE TABLE IF NOT EXISTS goal (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    applied_seq INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS goal_room ON goal(room_id, created_at);
  CREATE UNIQUE INDEX IF NOT EXISTS work_round_one_open ON work_round(room_id) WHERE status IN ('planning', 'active');
  CREATE TABLE IF NOT EXISTS room_event (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    room_id TEXT NOT NULL,
    round_id TEXT,
    actor TEXT,
    type TEXT NOT NULL,
    payload TEXT NOT NULL,
    idempotency_key TEXT,
    v INTEGER NOT NULL DEFAULT 1,
    at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS room_event_room ON room_event(room_id, seq);
  CREATE INDEX IF NOT EXISTS room_event_round ON room_event(room_id, round_id, seq);
  CREATE UNIQUE INDEX IF NOT EXISTS room_event_idempotency ON room_event(room_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
  -- 合同版本、义务和 NCR 是事实的只读投影：事实在 room_event，投影只服务查询和门禁。
  CREATE TABLE IF NOT EXISTS contract_revision (
    room_id TEXT NOT NULL,
    round_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    hash TEXT NOT NULL,
    parent_hash TEXT,
    payload TEXT NOT NULL,
    approved_by TEXT,
    approved_at INTEGER,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (room_id, round_id, revision)
  );
  CREATE TABLE IF NOT EXISTS work_obligation (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    round_id TEXT NOT NULL,
    semantic_key TEXT NOT NULL,
    kind TEXT NOT NULL,
    stage INTEGER,
    attempt INTEGER NOT NULL DEFAULT 1,
    parent_obligation_id TEXT,
    owner_member_id TEXT,
    state TEXT NOT NULL,
    contract_revision INTEGER,
    plan_revision INTEGER,
    payload TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS work_obligation_semantic ON work_obligation(room_id, round_id, semantic_key, attempt);
  CREATE INDEX IF NOT EXISTS work_obligation_room ON work_obligation(room_id, round_id, state);
  CREATE TABLE IF NOT EXISTS ncr (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL,
    round_id TEXT NOT NULL,
    obligation_id TEXT,
    assignment_id TEXT,
    evidence_id TEXT,
    verdict_id TEXT,
    contract_revision INTEGER,
    view_hash TEXT,
    clause_ids TEXT,
    status TEXT NOT NULL,
    payload TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ncr_room ON ncr(room_id, round_id, created_at);
  -- 帧/回合的处理凭证：一条帧只处理一次，靠库里的唯一键，而不是各条路径各记一个内存集合。
  CREATE TABLE IF NOT EXISTS frame_claim (
    room_id TEXT NOT NULL,
    key TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (room_id, key)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS work_item (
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
    lease_token TEXT,
    dedupe_key TEXT,
    last_error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS work_item_dedupe ON work_item(room_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
  CREATE INDEX IF NOT EXISTS work_item_due ON work_item(status, available_at);
  CREATE INDEX IF NOT EXISTS work_item_room ON work_item(room_id, status, available_at);
  ${MESSAGE_FTS_SQL}
  PRAGMA user_version = ${SCHEMA_VERSION};
`

export const createStore = ({ dataDir, emit = () => {}, roundGuard = null }) => {
  mkdirSync(dataDir, { recursive: true })
  const fresh = !existsSync(join(dataDir, 'crew.db'))
  const db = new DatabaseSync(join(dataDir, 'crew.db'))
  if (!fresh) {
    const row = db.prepare('PRAGMA user_version').get()
    const version = Number(row?.user_version ?? 0)
    if (version > SCHEMA_VERSION) {
      db.close()
      throw new Error(`数据库版本 ${version} 高于当前模型 ${SCHEMA_VERSION}；请升级应用`)
    }
    // 旧数据不迁移：版本不一致就重建，避免同一份状态有两套读法。
    if (version < SCHEMA_VERSION) {
      db.close()
      throw new Error(`数据库版本 ${version} 低于当前模型 ${SCHEMA_VERSION}；运行 npm run data:reset 重建本地数据`)
    }
  }
  db.exec(SCHEMA_SQL)
  // 快照水位：老库补一列，不重建数据。快照本身就是当前真相，把已有事件的水位记上，
  // 之后的增量从 `applied_seq` 之后接；新轮次从 0 开始。
  const roundColumns = db.prepare('PRAGMA table_info(work_round)').all().map(column => column.name)
  const hadAppliedSeq = roundColumns.includes('applied_seq')
  if (!hadAppliedSeq) {
    db.exec('ALTER TABLE work_round ADD COLUMN applied_seq INTEGER NOT NULL DEFAULT 0')
  }
  if (!roundColumns.includes('goal_id')) {
    db.exec('ALTER TABLE work_round ADD COLUMN goal_id TEXT')
  }
  // 索引必须在补列之后建：老库的 work_round 没有 goal_id，先建索引会直接启动失败。
  db.exec('CREATE INDEX IF NOT EXISTS work_round_goal ON work_round(goal_id, ordinal)')
  // 只给“刚补列”的老库回填一次。每次启动都回填会把新轮次的 0 水位误标成已应用完。
  if (!hadAppliedSeq) {
    db.exec(`UPDATE work_round
      SET applied_seq = COALESCE((SELECT MAX(seq) FROM room_event WHERE room_id = work_round.room_id), 0)
      WHERE applied_seq = 0`)
  }
  db.exec(`UPDATE work_round
    SET goal_id = json_extract(payload, '$.goalId')
    WHERE goal_id IS NULL AND json_extract(payload, '$.goalId') IS NOT NULL`)
  // 租约围栏：老库补一列。每次领取一个 token，旧处理器晚到的完成/失败/推迟改不动新一次尝试。
  const workColumns = db.prepare('PRAGMA table_info(work_item)').all().map(column => column.name)
  if (!workColumns.includes('lease_token')) {
    db.exec('ALTER TABLE work_item ADD COLUMN lease_token TEXT')
  }
  const integrity = db.prepare('PRAGMA integrity_check').get()?.integrity_check
  if (integrity !== 'ok') throw new Error(`数据库损坏：${integrity ?? '未知错误'}`)

  const work = createWorkStore({ db })
  const goals = createGoalStore({ db })
  goals.backfillFromRounds()
  const rounds = createRoundStore({ db, goals })
  const projects = createProjectStore({ db })

  const backup = file => {
    db.exec(`VACUUM INTO '${String(file).replaceAll("'", "''")}'`)
    return file
  }

  const readProfile = () => {
    const row = db.prepare('SELECT payload FROM profile WHERE id = 1').get()
    if (row === undefined) return { name: '', avatar: null, updatedAt: null }
    try {
      const value = JSON.parse(row.payload)
      return {
        name: typeof value?.name === 'string' ? value.name : '',
        avatar: typeof value?.avatar === 'string' ? value.avatar : null,
        updatedAt: Number.isFinite(value?.updatedAt) ? value.updatedAt : null,
      }
    } catch {
      return { name: '', avatar: null, updatedAt: null }
    }
  }

  const writeProfile = value => {
    const profile = {
      name: typeof value?.name === 'string' ? value.name : '',
      avatar: typeof value?.avatar === 'string' ? value.avatar : null,
      updatedAt: Number.isFinite(value?.updatedAt) ? value.updatedAt : Date.now(),
    }
    db.prepare('INSERT INTO profile (id, payload) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload')
      .run(JSON.stringify(profile))
    return profile
  }

  // 房间是长期容器；当前轮次是读取时组合出来的视图，不复制进 room payload。
  function composeRoomView(room) {
    const roundId = room.activeRoundId ?? room.lastRoundId
    if (typeof roundId !== 'string' || roundId === '') return room
    const workRound = rounds.readWorkRound(roundId, room.id)
    if (workRound === null) return room
    const view = { ...room }
    for (const field of ROUND_FIELDS) {
      if (workRound[field] !== undefined) view[field] = workRound[field]
    }
    view.workRound = workRound
    view.workRoundId = workRound.id
    // 目标身份/状态是投影；房间视图只多这一份只读结果，不复制进 room payload。
    view.goalProjection = goals.readGoal(workRound.goalId, room.id)
    // 上一轮只给交付卡需要的摘要：同一句再来时能说清和上次差在哪。
    view.previousRound = workRound.status === ROUND_STATUS.completed &&
      typeof workRound.previousRoundId === 'string' && workRound.previousRoundId !== ''
      ? previousDeliveryOf(rounds.readWorkRound(workRound.previousRoundId, room.id))
      : null
    return view
  }

  const readRoom = id => {
    const row = db.prepare('SELECT payload, version FROM room WHERE id = ?').get(id)
    if (row === undefined) return null
    const room = JSON.parse(row.payload)
    room.version = row.version
    return composeRoomView(room)
  }

  // 建房把项目、房间和第一轮当成一件事写：任何一张表失败都一起回滚，不留下半间房。
  // 只包普通的写方法；不要在 fn 里再调自己开事务的方法（facts/assignments/updateRound）。
  const transaction = fn => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  // 只用于建房与种子；已有房间的状态变更走 updateRoom，避免丢更新。
  const writeRoom = room => {
    const version = Number(room.version ?? 1)
    room.version = version
    db.prepare(
      'INSERT INTO room (id, payload, version) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, version = excluded.version',
    ).run(room.id, JSON.stringify(room), version)
    return room
  }

  const readRooms = () => db.prepare('SELECT payload, version FROM room ORDER BY rowid').all()
    .map(row => composeRoomView({ ...JSON.parse(row.payload), version: row.version }))

  const roundIdForRead = roomId => {
    const room = readRoom(roomId)
    if (room === null) return null
    return room.activeRoundId ?? room.lastRoundId ?? null
  }

  // touch=false：这次写不算“房间有活动”（空转标记），不刷新 updatedAt。
  function applyRoundPatch(roundId, patch, { touch = true, remove = [] } = {}) {
    const row = db.prepare('SELECT payload, version FROM work_round WHERE id = ?').get(roundId)
    if (row === undefined) return null
    const round = JSON.parse(row.payload)
    for (const key of remove) delete round[key]
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) round[key] = value
    }
    const version = Number(row.version) + 1
    round.version = version
    if (touch) round.updatedAt = Date.now()
    const updated = db.prepare(
      'UPDATE work_round SET project_id = ?, ordinal = ?, status = ?, payload = ?, version = ?, updated_at = ? WHERE id = ? AND version = ?',
    ).run(
      round.projectId ?? null, round.ordinal ?? 1, round.status ?? ROUND_STATUS.planning,
      JSON.stringify(round), version, round.updatedAt, roundId, row.version,
    )
    return Number(updated.changes) > 0 ? round : null
  }

  // 认领一条帧/回合：第一次返回 true，之后都返回 false。
  // 重启、重放、两条连接同时送到，都只会有一个赢家。
  const claimFrame = (roomId, key) => {
    if (typeof roomId !== 'string' || roomId === '' || typeof key !== 'string' || key === '') return false
    const result = db.prepare('INSERT OR IGNORE INTO frame_claim (room_id, key, at) VALUES (?, ?, ?)').run(roomId, key, Date.now())
    return Number(result.changes) > 0
  }

  // 只读查询：重放时用来区分“没开始过”和“开始了但没做完”。
  const hasFrameClaim = (roomId, key) => {
    if (typeof roomId !== 'string' || roomId === '' || typeof key !== 'string' || key === '') return false
    return db.prepare('SELECT 1 FROM frame_claim WHERE room_id = ? AND key = ?').get(roomId, key) !== undefined
  }

  // 每个房间留最近 20000 条凭证：够覆盖任何一次重放，又不让它无限长。
  const pruneFrames = (roomId, { keep = 20_000 } = {}) => Number(db.prepare(
    'DELETE FROM frame_claim WHERE room_id = ? AND key NOT IN (SELECT key FROM frame_claim WHERE room_id = ? ORDER BY at DESC LIMIT ?)',
  ).run(roomId, roomId, Math.max(0, Number(keep) || 0)).changes)

  const insertEvent = (roomId, event) => {
    const row = {
      id: randomUUID(),
      roomId,
      roundId: event.roundId === undefined ? roundIdForRead(roomId) : event.roundId,
      actor: event.actor ?? null,
      type: String(event.type),
      payload: JSON.stringify(event.payload ?? {}),
      idempotencyKey: event.idempotencyKey ?? null,
      v: Number.isInteger(event.v) ? event.v : 1,
      at: event.at ?? Date.now(),
    }
    db.prepare('INSERT INTO room_event (id, room_id, round_id, actor, type, payload, idempotency_key, v, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.roomId, row.roundId, row.actor, row.type, row.payload, row.idempotencyKey, row.v, row.at)
    return { ...row, seq: Number(db.prepare('SELECT seq FROM room_event WHERE id = ?').get(row.id)?.seq ?? 0) }
  }

  const mirrorEvent = (roomId, row) => {
    try {
      const room = readRoom(roomId)
      if (room === null || room.demo === true || typeof room.repoPath !== 'string' || room.repoPath === '') return
      appendEventLog(room, { id: row.id, roomId, type: row.type, payload: JSON.parse(row.payload), at: row.at })
    } catch (error) {
      log.warn(`room event mirror failed: ${roomId} ${error?.message ?? error}`)
    }
  }

  const timeline = createTimelineStore({ db, emit, readRoom, roundIdForRead, insertEvent, mirrorEvent })
  const roundProjector = createRoundProjector({ db })
  // 事实与效果同事务；投影只做 SQL，读事实写只读模型。轮次收口也在它的事务里复用同一份写入。
  const factsStore = createFactsStore({ db, enqueueWork: work.enqueueWork })
  const roundLifecycle = createRoundLifecycleStore({
    db,
    readRoom,
    writeWorkRound: rounds.writeWorkRound,
    readWorkRound: rounds.readWorkRound,
    insertEvent,
    mirrorEvent,
    projectFacts: roundProjector,
    writeFacts: factsStore.writeFacts,
    persistMessage: (message, options = {}) => {
      const room = readRoom(message.roomId)
      return timeline.persistMessage(
        { ...message, id: randomUUID(), seq: timeline.nextSeq(), ts: Date.now() },
        { ...options, transcript: room?.demo !== true && options.transcript !== false },
      )
    },
    mirrorMessage: message => timeline.mirrorMessage(message),
    emitMessage: (message, seq) => emit('msg', message, seq),
  })
  const assignments = createAssignmentStore({ db, readRoom, roundIdForRead })
  const appendFacts = options => factsStore.appendFacts({ ...options, project: options?.project ?? roundProjector })

  // 状态守卫：影子模式只记诊断；strict 模式直接拒绝写坏的状态。
  const guardState = (roomId, view, before) => {
    // 示例房是一次性夹具，不是跑出来的房间：它的「状态」是给人看的样例，没有引擎维护，
    // 也没有结果证据可言。拿真实房间的不变量去判它，只会让新用户第一次打开就遇到坏房。
    if (roundGuard === null || view.roomType !== 'studio' || view.demo === true) return []
    const changed = before === null
      || JSON.stringify(before.stages) !== JSON.stringify(view.stages)
      || before.status !== view.status
      || JSON.stringify(before.plan) !== JSON.stringify(view.plan)
      || JSON.stringify(before.members) !== JSON.stringify(view.members)
    if (!changed) return []
    const findings = roundGuard({ room: view, messages: timeline.readMessages(roomId) })
    const violations = Array.isArray(findings?.violations) ? findings.violations : []
    const drift = Array.isArray(findings?.drift) ? findings.drift : []
    if (violations.length === 0 && drift.length === 0) return []
    // 默认 strict：影子跑过的房间（含浸泡与真实交付）零告警，写坏的状态不该再进来。
    // 排查时不拦、只看记录：LODGE_STATE_GUARD=shadow。
    if (process.env.LODGE_STATE_GUARD !== 'shadow') {
      throw new Error(`状态不变量被破坏：${[...violations, ...drift].join('；')}`)
    }
    log.warn(`[state] ${roomId}: ${[...violations, ...drift].join('；')}`)
    return [{ type: 'state.violation', payload: { violations, drift } }]
  }

  // 房间写入：只认房间自己的字段；轮次字段必须走 updateRound，别再隐式改到旧轮。
  const updateRoom = (id, mutate) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const row = db.prepare('SELECT payload, version FROM room WHERE id = ?').get(id)
      if (row === undefined) {
        db.exec('ROLLBACK')
        return null
      }
      const stored = JSON.parse(row.payload)
      const before = structuredClone(stored)
      const change = mutate(stored)
      if (change === null || change === undefined || change === false) {
        db.exec('ROLLBACK')
        return null
      }
      for (const field of ROUND_FIELDS) {
        if (JSON.stringify(stored[field]) !== JSON.stringify(before[field])) {
          throw new Error(`轮次字段 ${field} 要用 updateRound 写`)
        }
      }
      const guardEvents = guardState(id, composeRoomView(stored), null)
      const version = Number(row.version) + 1
      stored.version = version
      db.prepare('UPDATE room SET payload = ?, version = ? WHERE id = ? AND version = ?')
        .run(JSON.stringify(stored), version, id, row.version)
      const events = []
      for (const event of [...(change.events ?? []), ...guardEvents]) events.push(insertEvent(id, event))
      db.exec('COMMIT')
      for (const event of events) mirrorEvent(id, event)
      return composeRoomView(stored)
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  // 当前轮写入：mutate 拿到房间和轮次组合视图；轮次字段写回 work_round，房间字段写回 room。
  const updateRound = (id, mutate, { touch = true } = {}) => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const row = db.prepare('SELECT payload, version FROM room WHERE id = ?').get(id)
      if (row === undefined) {
        db.exec('ROLLBACK')
        return null
      }
      const raw = JSON.parse(row.payload)
      raw.version = row.version
      const view = composeRoomView(raw)
      const before = structuredClone(view)
      const change = mutate(view)
      if (change === null || change === undefined || change === false) {
        db.exec('ROLLBACK')
        return null
      }
      const guardEvents = guardState(id, view, before)
      // updateRound 只写轮次字段；房间字段必须走 updateRoom。视图自带的组合字段不算变化。
      const viewOnly = new Set(['workRound', 'workRoundId', 'goalProjection', 'previousRound', 'version'])
      const extra = []
      for (const key of new Set([...Object.keys(before), ...Object.keys(view)])) {
        if (ROUND_FIELDS.includes(key) || viewOnly.has(key)) continue
        if (JSON.stringify(before[key]) !== JSON.stringify(view[key])) extra.push(key)
      }
      if (extra.length > 0) {
        throw new Error(`updateRound 只能写轮次字段；这些是房间字段：${extra.join('、')}`)
      }

      if (view.workRound !== undefined) {
        const roundPatch = {}
        const roundRemove = []
        for (const field of ROUND_FIELDS) {
          if (view[field] === undefined && before[field] !== undefined) {
            roundRemove.push(field)
            continue
          }
          if (JSON.stringify(view[field]) !== JSON.stringify(before[field])) roundPatch[field] = view[field]
        }
        if (Object.keys(roundPatch).length > 0 || roundRemove.length > 0) {
          if (raw.activeRoundId === undefined || raw.activeRoundId === null) {
            throw new Error('已结束的轮次不能再改')
          }
          const updatedRound = applyRoundPatch(view.workRound.id, roundPatch, { touch, remove: roundRemove })
          if (updatedRound === null) {
            db.exec('ROLLBACK')
            return null
          }
        }
      }

      const storedRoom = { ...view }
      if (view.workRound !== undefined) {
        for (const field of ROUND_FIELDS) delete storedRoom[field]
        delete storedRoom.workRound
        delete storedRoom.workRoundId
      }
      const version = Number(row.version) + 1
      storedRoom.version = version
      db.prepare('UPDATE room SET payload = ?, version = ? WHERE id = ? AND version = ?')
        .run(JSON.stringify(storedRoom), version, id, row.version)
      const events = []
      for (const event of [...(change.events ?? []), ...guardEvents]) events.push(insertEvent(id, event))
      if (view.workRound !== undefined && view.workRound !== null && events.length > 0) {
        const last = events[events.length - 1].seq
        if (Number.isInteger(last) && last > 0) {
          db.prepare('UPDATE work_round SET applied_seq = ? WHERE id = ? AND applied_seq < ?')
            .run(last, view.workRound.id, last)
        }
      }
      db.exec('COMMIT')
      for (const event of events) mirrorEvent(id, event)
      return composeRoomView(storedRoom)
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  // 这间房用过的项目：删房时一起清掉（同一事务里删没有别的轮次引用的那些）。
  const projectsOfRoom = id => db.prepare(
    'SELECT DISTINCT project_id AS id FROM work_round WHERE room_id = ? AND project_id IS NOT NULL',
  ).all(id).map(row => row.id)

  const deleteRoom = id => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const projectIds = projectsOfRoom(id)
      db.prepare('DELETE FROM messages WHERE room_id = ?').run(id)
      db.prepare('DELETE FROM message_fts WHERE room_id = ?').run(id)
      db.prepare('DELETE FROM assignment WHERE room_id = ?').run(id)
      db.prepare('DELETE FROM work_round WHERE room_id = ?').run(id)
      db.prepare('DELETE FROM goal WHERE room_id = ?').run(id)
      db.prepare('DELETE FROM room_event WHERE room_id = ?').run(id)
      db.prepare('DELETE FROM contract_revision WHERE room_id = ?').run(id)
      db.prepare('DELETE FROM work_obligation WHERE room_id = ?').run(id)
      db.prepare('DELETE FROM ncr WHERE room_id = ?').run(id)
      db.prepare('DELETE FROM work_item WHERE room_id = ?').run(id)
      db.prepare('DELETE FROM frame_claim WHERE room_id = ?').run(id)
      const result = db.prepare('DELETE FROM room WHERE id = ?').run(id)
      // 项目是轮次的分组：这一轮都删完了、没有别的轮次还引用它，项目也一起走。
      for (const projectId of projectIds) {
        const stillUsed = db.prepare('SELECT 1 FROM work_round WHERE project_id = ? LIMIT 1').get(projectId)
        if (stillUsed === undefined) db.prepare('DELETE FROM project WHERE id = ?').run(projectId)
      }
      db.exec('COMMIT')
      return Number(result.changes) > 0
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  // 建房直接写 work_round 时补一条带完整初始快照的 round.started，并把水位推进到它。
  const recordRoundStarted = ({ roomId, round } = {}) => {
    if (typeof roomId !== 'string' || roomId === '' || typeof round?.id !== 'string' || round.id === '') return null
    const event = insertEvent(roomId, {
      type: 'round.started',
      v: 2,
      roundId: round.id,
      payload: {
        roundId: round.id,
        ordinal: round.ordinal,
        stages: (Array.isArray(round.stages) ? round.stages : []).map(stage => ({
          title: stage.title,
          kind: stage.kind,
          deliverable: stage.deliverable ?? '',
          assignees: Array.isArray(stage.assignees) ? stage.assignees : [],
        })),
        snapshot: round,
      },
    })
    db.prepare('UPDATE work_round SET applied_seq = ? WHERE id = ?').run(event.seq, round.id)
    return event
  }

  return {
    db,
    fresh,
    recordRoundStarted,
    readRoom,
    readProfile,
    writeProfile,
    backup,
    writeRoom,
    transaction,
    updateRoom,
    updateRound,
    readRooms,
    deleteRoom,
    projectsOfRoom,
    claimFrame,
    hasFrameClaim,
    pruneFrames,
    appendFacts,
    readFacts: factsStore.readFacts,
    latestFactSeq: factsStore.latestFactSeq,
    ...rounds,
    ...roundLifecycle,
    ...goals,
    ...projects,
    ...assignments,
    ...timeline,
    ...work,
  }
}
