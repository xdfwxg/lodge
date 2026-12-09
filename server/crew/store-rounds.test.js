import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { SCHEMA_VERSION, createStore } from './store.js'
import { createRoundLifecycleStore } from './store/rounds.js'
import { idleRoundOf } from './round-idle.js'

const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'lodge-store-rounds-'))
  return { dir, store: createStore({ dataDir: dir }) }
}

test('a fresh store carries the current schema version', () => {
  const { dir, store } = temp()
  try {
    assert.equal(Number(store.db.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION)
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an old schema refuses to open until the data reset', () => {
  const { dir, store } = temp()
  store.db.exec('PRAGMA user_version = 1')
  store.db.close()
  try {
    assert.throws(
      () => createStore({ dataDir: dir }),
      /npm run data:reset/,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a goal reads its status from the rounds that point at it', () => {
  const { dir, store } = temp()
  try {
    const round = {
      id: 'round-1',
      roomId: 'room-1',
      ordinal: 1,
      status: 'active',
      goalId: 'goal-1',
      goal: '做导出',
      startedAt: 1,
      stages: [],
    }
    store.writeWorkRound(round)
    assert.deepEqual(store.readGoal('goal-1', 'room-1'), {
      id: 'goal-1',
      roomId: 'room-1',
      title: '做导出',
      status: 'open',
      createdAt: 1,
      startedAt: 1,
      completedAt: null,
    })
    store.writeWorkRound({ ...round, status: 'completed', completedAt: 20 })
    const done = store.readGoal('goal-1', 'room-1')
    assert.equal(done.status, 'done')
    assert.equal(done.completedAt, 20)
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('projects keep a versioned north star across updates', () => {
  const { dir, store } = temp()
  try {
    const project = store.writeProject({ id: 'project-1', name: 'Lodge', northStar: '住得更好' })
    assert.deepEqual(store.readProject('project-1'), project)
    const updated = store.updateProject('project-1', current => {
      current.northStar = '住得更安静'
      return true
    })
    assert.equal(updated.northStar, '住得更安静')
    assert.equal(updated.version, 2)
    assert.deepEqual(store.readProjects().map(item => item.id), ['project-1'])
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('work rounds are ordinal, project-scoped and versioned', () => {
  const { dir, store } = temp()
  try {
    const first = store.writeWorkRound({
      id: 'round-1', roomId: 'room-1', projectId: 'project-1', goal: '修登录超时',
    })
    assert.equal(first.ordinal, 1)
    assert.equal(first.status, 'planning')
    store.updateWorkRound('round-1', current => {
      current.status = 'completed'
      return true
    })
    const second = store.writeWorkRound({
      id: 'round-2', roomId: 'room-1', projectId: 'project-2', goal: '加导出',
    })
    assert.equal(second.ordinal, 2)
    assert.equal(store.nextWorkRoundOrdinal('room-1'), 3)
    assert.deepEqual(store.readWorkRounds('room-1').map(item => item.id), ['round-1', 'round-2'])
    assert.deepEqual(store.readWorkRoundsByProject('project-1').map(item => item.id), ['round-1'])

    const updated = store.updateWorkRound('round-2', current => {
      current.status = 'completed'
      return true
    })
    assert.equal(updated.status, 'completed')
    assert.equal(updated.version, 2)
    assert.equal(store.readWorkRound('round-2', 'room-1').status, 'completed')
    assert.equal(store.readWorkRound('round-2', 'other-room'), null)
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a round starts and finishes atomically, with one open round per room', () => {
  const { dir, store } = temp()
  try {
    store.writeRoom({
      id: 'room-1', name: '工作室', roomType: 'studio', state: 'idle',
      activeRoundId: null, lastRoundId: null, members: [],
    })
    const started = store.startWorkRound({
      roomId: 'room-1',
      round: { id: 'round-1', roomId: 'room-1', ordinal: 1, status: 'active', goal: '修登录超时', stages: [] },
    })
    assert.equal(started.room.state, 'active')
    assert.equal(started.room.activeRoundId, 'round-1')
    assert.equal(store.startWorkRound({
      roomId: 'room-1',
      round: { id: 'round-2', roomId: 'room-1', ordinal: 2, status: 'active', goal: '加导出', stages: [] },
    }), null)

    const finished = store.finishWorkRound({
      roomId: 'room-1',
      roundId: 'round-1',
      status: 'completed',
      eventType: 'round.completed',
      idempotencyKey: 'round-complete:round-1',
      message: { kind: 'conclusion', authorId: 'planner', text: '已交付：修登录超时', meta: { roundId: 'round-1' } },
    })
    assert.equal(finished.room.state, 'idle')
    assert.equal(finished.room.activeRoundId, null)
    assert.equal(finished.room.lastRoundId, 'round-1')
    assert.equal(finished.round.status, 'completed')
    assert.equal(finished.message.workRoundId, 'round-1')

    const duplicate = store.finishWorkRound({
      roomId: 'room-1',
      roundId: 'round-1',
      status: 'completed',
      eventType: 'round.completed',
      idempotencyKey: 'round-complete:round-1',
      message: { kind: 'conclusion', authorId: 'planner', text: '已交付：修登录超时', meta: { roundId: 'round-1' } },
    })
    assert.equal(duplicate.duplicate, true)
    assert.equal(store.readMessages('room-1').filter(message => message.kind === 'conclusion').length, 1)

    store.appendMessage('room-1', { kind: 'chat', authorId: 'you', text: '空闲时说的话' })
    assert.equal(store.readMessages('room-1').some(message => message.text === '空闲时说的话'), true)
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('finishing a round cancels its work and leaves room-level work alone', () => {
  const { dir, store } = temp()
  try {
    store.writeRoom({
      id: 'room-1', name: '工作室', roomType: 'studio', state: 'active', activeRoundId: 'round-1',
    })
    store.startWorkRound({
      roomId: 'room-1',
      round: { id: 'round-1', roomId: 'room-1', ordinal: 1, status: 'active', goal: '修登录超时', stages: [] },
    })
    store.enqueueWork({ roomId: 'room-1', roundId: 'round-1', kind: 'round-work', payload: {} })
    store.enqueueWork({ roomId: 'room-1', kind: 'approval', dedupeKey: 'room-card', payload: {} })

    store.finishWorkRound({ roomId: 'room-1', roundId: 'round-1', status: 'completed' })

    const items = store.readWork('room-1')
    assert.equal(items.find(item => item.round_id === 'round-1').status, 'cancelled')
    assert.equal(items.find(item => item.round_id === null).status, 'pending')
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('reclaiming an expired lease reports work that ran out of attempts', () => {
  const { dir, store } = temp()
  try {
    store.enqueueWork({ id: 'dead-1', roomId: 'room-1', kind: 'approval', availableAt: 0, maxAttempts: 1 })
    const claimed = store.claimWork('room-1', { now: 1_000, leaseMs: 10 })
    assert.equal(claimed.id, 'dead-1')
    const reclaimed = store.reclaimWork({ now: 2_000 })
    assert.deepEqual(reclaimed.dead.map(item => item.id), ['dead-1'])
    assert.equal(store.readWork('room-1')[0].status, 'failed')
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('replayed events keep the idempotency key guard', () => {
  const { dir, store } = temp()
  try {
    store.writeRoom({ id: 'room-1', name: '工作室', state: 'active', activeRoundId: 'round-1' })
    store.startWorkRound({
      roomId: 'room-1',
      round: { id: 'round-1', roomId: 'room-1', ordinal: 1, status: 'active', goal: '修登录超时', stages: [] },
    })
    store.finishWorkRound({
      roomId: 'room-1', roundId: 'round-1', status: 'completed',
      eventType: 'round.completed', idempotencyKey: 'round-complete:round-1',
    })
    assert.equal(store.recoverEvent({
      id: 'replayed-event', roomId: 'room-1', type: 'round.completed',
      payload: {}, idempotencyKey: 'round-complete:round-1',
    }), null)
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('expired work leases are reclaimed and failures back off', () => {
  const { dir, store } = temp()
  try {
    const queued = store.enqueueWork({ roomId: 'room-1', kind: 'approval', dedupeKey: 'source-1', availableAt: 0 })
    const first = store.claimWork('room-1', { now: 1_000, leaseMs: 10 })
    assert.equal(first.id, queued.id)
    assert.equal(store.reclaimWork({ now: 2_000 }).changes, 1)
    assert.equal(store.readWork('room-1')[0].status, 'pending')
    const second = store.claimWork('room-1', { now: 3_000, leaseMs: 10 })
    assert.equal(second.id, queued.id)
    store.failWork(queued.id, 'temporary failure', { leaseToken: second.leaseToken })
    const pending = store.readWork('room-1')[0]
    assert.equal(pending.status, 'pending')
    assert.equal(pending.attempts, 2)
    assert.match(pending.last_error, /temporary failure/)
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a round snapshot records the event watermark it already applied', () => {
  const { dir, store } = temp()
  try {
    store.writeRoom({
      id: 'room-1', name: '工作室', state: 'active', activeRoundId: 'round-1',
      members: [], roomType: 'studio',
    })
    store.writeWorkRound({ id: 'round-1', roomId: 'room-1', goal: '等复核', stages: [] })
    assert.equal(store.readWorkRound('round-1').appliedSeq, 0)
    store.updateRound('room-1', current => {
      current.waits = [{ key: 'review:0:v', kind: 'review', stage: 0, owner: 'v' }]
      return { events: [{ type: 'wait.opened', payload: { key: 'review:0:v' } }] }
    })
    const round = store.readWorkRound('round-1')
    const latest = store.db.prepare('SELECT MAX(seq) AS seq FROM room_event WHERE room_id = ?').get('room-1').seq
    assert.ok(round.appliedSeq > 0)
    assert.equal(round.appliedSeq, latest, '快照水位追上这一事务里最后一条事件')
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('per-round facts land in work_round, not the room payload', () => {
  const { dir, store } = temp()
  try {
    store.writeRoom({
      id: 'room-1', name: '工作室', state: 'active', activeRoundId: 'round-1',
      members: [], roomType: 'studio',
    })
    store.writeWorkRound({ id: 'round-1', roomId: 'room-1', goal: '继续', stages: [] })
    const updated = store.updateRound('room-1', current => {
      current.sessionEpoch = 2
      current.scopeGrants = { 0: { worker: ['src/a.js'] } }
      current.boundaryRetries = { '0:1': 1 }
      current.selfCheckRetries = { 'check-1': 2 }
      current.reviewRetried = { evidenceId: 'ev-1', retried: false, at: 1 }
      current.supplement = { stage: 0, targets: ['worker'], at: 1 }
      return { events: [] }
    })
    assert.ok(updated !== null)
    const round = store.readWorkRound('round-1')
    assert.equal(round.sessionEpoch, 2)
    assert.deepEqual(round.scopeGrants, { 0: { worker: ['src/a.js'] } })
    assert.deepEqual(round.boundaryRetries, { '0:1': 1 })
    assert.deepEqual(round.selfCheckRetries, { 'check-1': 2 })
    assert.deepEqual(round.reviewRetried, { evidenceId: 'ev-1', retried: false, at: 1 })
    assert.deepEqual(round.supplement, { stage: 0, targets: ['worker'], at: 1 })
    const payload = JSON.parse(store.db.prepare('SELECT payload FROM room WHERE id = ?').get('room-1').payload)
    for (const field of ['sessionEpoch', 'scopeGrants', 'boundaryRetries', 'selfCheckRetries', 'reviewRetried', 'supplement']) {
      assert.equal(payload[field], undefined, `${field} 不应该落在房间 payload`)
    }
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('updateRound reads the active round as a view and writes its fields back to the round', () => {
  const { dir, store } = temp()
  try {
    store.writeRoom({
      id: 'room-1', name: '工作室', state: 'active', activeRoundId: 'round-1',
      members: [], roomType: 'studio',
    })
    store.writeWorkRound({
      id: 'round-1', roomId: 'room-1', goal: '修登录超时',
      stages: [{ title: '实现', kind: 'deliverable', state: 'active' }],
    })

    const view = store.readRoom('room-1')
    assert.equal(view.goal, '修登录超时')
    assert.equal(view.workRound.id, 'round-1')
    assert.equal(view.stages[0].state, 'active')

    const updated = store.updateRound('room-1', current => {
      current.stages[0].state = 'passed'
      return { events: [] }
    })
    assert.equal(updated.stages[0].state, 'passed')
    assert.equal(store.readWorkRound('round-1').stages[0].state, 'passed')

    const raw = JSON.parse(store.db.prepare('SELECT payload FROM room WHERE id = ?').get('room-1').payload)
    assert.equal(raw.stages, undefined)
    assert.equal(raw.goal, undefined)
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a completed round stays readable after the studio goes idle', () => {
  const { dir, store } = temp()
  try {
    store.writeRoom({
      id: 'room-1', name: '工作室', state: 'idle', lastRoundId: 'round-1',
    })
    store.writeWorkRound({
      id: 'round-1', roomId: 'room-1', goal: '修登录超时', status: 'completed',
    })
    const view = store.readRoom('room-1')
    assert.equal(view.state, 'idle')
    assert.equal(view.goal, '修登录超时')
    assert.equal(view.workRound.status, 'completed')
    assert.throws(
      () => store.updateRound('room-1', current => { current.goal = '改旧轮' ; return { events: [] } }),
      /已结束的轮次/,
    )
    assert.equal(store.readWorkRound('round-1', 'room-1').goal, '修登录超时')
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a completed round carries a small previous-round summary for the delivery card', () => {
  const { dir, store } = temp()
  try {
    store.writeRoom({ id: 'room-1', name: '工作室', state: 'idle', lastRoundId: 'round-2' })
    store.writeWorkRound({
      id: 'round-1',
      roomId: 'room-1',
      goal: '修登录超时',
      status: 'completed',
      startedAt: 1_000,
      completedAt: 61_000,
      usage: { turns: 2, costMicroUsd: 1_000, costStatus: 'reported' },
      deliverySnapshot: { stages: [{ passed: true, ncrCount: 0, changedFiles: ['a.js'] }] },
    })
    store.writeWorkRound({
      id: 'round-2',
      roomId: 'room-1',
      goal: '修登录超时',
      status: 'completed',
      previousRoundId: 'round-1',
      startedAt: 70_000,
      completedAt: 90_000,
    })
    const view = store.readRoom('room-1')
    assert.equal(view.previousRound.files, 1)
    assert.equal(view.previousRound.reworks, 0)
    assert.equal(view.previousRound.durationMs, 60_000)
    assert.equal(view.previousRound.passed, true)
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('messages and assignments default to the active round', () => {
  const { dir, store } = temp()
  try {
    store.writeRoom({
      id: 'room-1', demo: true, name: '工作室', roomType: 'studio', state: 'active', activeRoundId: 'round-1',
    })
    store.appendMessage('room-1', { kind: 'system', text: '这一轮' })
    store.appendMessage('room-1', { kind: 'system', text: '旧轮', workRoundId: 'round-0' })
    assert.deepEqual(store.readMessages('room-1').map(item => item.text), ['这一轮'])
    assert.deepEqual(store.readMessages('room-1', { workRoundId: null }).map(item => item.text), ['这一轮', '旧轮'])
    assert.equal(store.readMessages('room-1')[0].workRoundId, 'round-1')

    store.writeAssignment({ id: 'assignment-1', roomId: 'room-1', stageIndex: 0 })
    assert.equal(store.readAssignment('assignment-1').workRoundId, 'round-1')
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a studio message after completion belongs to the last round, not the room', () => {
  const { dir, store } = temp()
  try {
    store.writeRoom({
      id: 'room-1', demo: true, name: '工作室', roomType: 'studio', state: 'idle', lastRoundId: 'round-1',
    })
    store.appendMessage('room-1', { kind: 'chat', text: '迟到的总结' })
    assert.equal(store.readMessages('room-1')[0].workRoundId, 'round-1')

    // 聊天室是连续时间线，不按轮次切走。
    store.writeRoom({
      id: 'room-2', demo: true, name: '聊天室', roomType: 'chat', state: 'active', activeRoundId: 'round-9',
    })
    store.appendMessage('room-2', { kind: 'chat', text: '聊天' })
    assert.equal(store.readMessages('room-2')[0].workRoundId, undefined)
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('messages and assignments can be read inside one work round only', () => {
  const { dir, store } = temp()
  try {
    store.writeRoom({ id: 'room-1', demo: true, name: '工作室', state: 'idle' })
    store.appendMessage('room-1', { kind: 'system', text: '第一轮', workRoundId: 'round-1' })
    store.appendMessage('room-1', { kind: 'system', text: '第二轮', workRoundId: 'round-2' })
    assert.deepEqual(store.readMessages('room-1', { workRoundId: 'round-1' }).map(item => item.text), ['第一轮'])
    assert.deepEqual(store.readMessages('room-1').map(item => item.text), ['第一轮', '第二轮'])

    store.writeAssignment({
      id: 'assignment-1', roomId: 'room-1', workRoundId: 'round-1', stageIndex: 0,
    })
    store.writeAssignment({
      id: 'assignment-2', roomId: 'room-1', workRoundId: 'round-2', stageIndex: 0,
    })
    assert.deepEqual(
      store.readAssignments('room-1', { workRoundId: 'round-1' }).map(item => item.id),
      ['assignment-1'],
    )
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('deleting a room cascades its rounds and round-scoped rows', () => {
  const { dir, store } = temp()
  try {
    store.writeRoom({ id: 'room-1', demo: true, name: '工作室', state: 'idle' })
    store.writeWorkRound({ id: 'round-1', roomId: 'room-1', goal: '修登录超时' })
    store.appendMessage('room-1', { kind: 'system', text: '第一轮', workRoundId: 'round-1' })
    store.writeAssignment({
      id: 'assignment-1', roomId: 'room-1', workRoundId: 'round-1', stageIndex: 0,
    })

    assert.equal(store.deleteRoom('room-1'), true)
    assert.equal(store.readWorkRound('round-1'), null)
    assert.deepEqual(store.readMessages('room-1'), [])
    assert.deepEqual(store.readAssignments('room-1'), [])
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a message that started in the previous round stays in the previous round', () => {
  const { dir, store } = temp()
  try {
    store.writeRoom({
      id: 'room-1', name: '工作室', roomType: 'studio', state: 'idle',
      activeRoundId: null, lastRoundId: null, members: [],
    })
    store.startWorkRound({ roomId: 'room-1', round: { id: 'round-1', roomId: 'room-1', ordinal: 1, status: 'active', startedAt: 1000, goal: '第一步', stages: [] } })
    store.finishWorkRound({ roomId: 'room-1', roundId: 'round-1', status: 'completed' })
    store.startWorkRound({ roomId: 'room-1', round: { id: 'round-2', roomId: 'room-1', ordinal: 2, status: 'active', startedAt: 3000, goal: '第二步', stages: [] } })
    const late = store.upsertMessage({ id: 'late-1', roomId: 'room-1', ts: 2500, kind: 'chat', authorId: 'planner', text: '上一轮的收尾' })
    assert.equal(late.workRoundId, 'round-1')
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})


test('a round opening message is broadcast after the round commits', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lodge-round-broadcast-'))
  try {
    const events = []
    const store = createStore({ dataDir: dir, emit: (type, payload) => events.push([type, payload]) })
    store.writeRoom({ id: 'room-1', name: '工作室', roomType: 'studio', state: 'idle', activeRoundId: null, lastRoundId: null, members: [] })
    store.startWorkRound({
      roomId: 'room-1',
      round: { id: 'round-1', roomId: 'room-1', ordinal: 1, status: 'active', goal: '开始', stages: [] },
      message: { kind: 'chat', authorId: 'you', text: '开始这一轮' },
    })
    const message = events.find(([type]) => type === 'msg')?.[1]
    assert.equal(message?.text, '开始这一轮')
    store.db.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a rolled-back round start leaves no transcript message behind', () => {
  const { dir, store } = temp()
  try {
    const work = join(dir, 'work')
    mkdirSync(work, { recursive: true })
    store.writeRoom({
      id: 'room-1', name: '工作室', roomType: 'studio', state: 'idle',
      activeRoundId: null, lastRoundId: null, members: [], repoPath: work,
    })
    store.db.exec("CREATE TRIGGER fail_round_event BEFORE INSERT ON room_event BEGIN SELECT RAISE(ABORT, 'boom'); END;")
    assert.throws(() => store.startWorkRound({
      roomId: 'room-1',
      round: { id: 'round-1', roomId: 'room-1', ordinal: 1, status: 'active', goal: '开始', stages: [] },
      message: { kind: 'chat', authorId: 'you', text: '开始这一轮' },
    }), /boom/)
    assert.equal(store.readMessages('room-1').length, 0)
    assert.equal(existsSync(join(work, '.crew', 'rooms', 'room-1', 'transcript.jsonl')), false)
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a terminal round cannot be updated through the work-round store', () => {
  const { dir, store } = temp()
  try {
    store.writeRoom({ id: 'room-1', name: '工作室', roomType: 'studio', state: 'idle', activeRoundId: null, lastRoundId: null, members: [] })
    store.startWorkRound({ roomId: 'room-1', round: { id: 'round-1', roomId: 'room-1', ordinal: 1, status: 'active', goal: 'x', stages: [] } })
    store.finishWorkRound({ roomId: 'room-1', roundId: 'round-1', status: 'completed' })
    assert.equal(store.updateWorkRound('round-1', round => { round.goal = 'changed'; return true }), null)
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a delivered round can be reopened for a person-requested rewind, and then written', () => {
  const { dir, store } = temp()
  try {
    store.writeRoom({ id: 'room-1', name: '工作室', roomType: 'studio', state: 'idle', activeRoundId: null, lastRoundId: null, members: [] })
    store.startWorkRound({ roomId: 'room-1', round: { id: 'round-1', roomId: 'room-1', ordinal: 1, status: 'active', goal: 'x', stages: [{ title: 'a', state: 'passed' }] } })
    store.finishWorkRound({
      roomId: 'room-1',
      roundId: 'round-1',
      status: 'completed',
      patch: { completedAt: 123, completedCommit: 'abc', completion: { stages: [] } },
    })
    // 普通写入口拒绝终态轮次；只有 resume / rewind 这条重开路能打开它。
    assert.throws(() => store.updateRound('room-1', current => {
      current.stages = [{ title: 'a', state: 'active' }]
      return { events: [] }
    }), /已结束的轮次不能再改/)
    const reopened = store.reopenWorkRound({ roomId: 'room-1', roundId: 'round-1' })
    assert.equal(reopened.round.status, 'active')
    assert.equal(reopened.round.completedAt, undefined)
    assert.equal(reopened.round.completedCommit, undefined)
    // 重开是新的会话边界：同一条回合 id 上，epoch 必须往前走。
    assert.equal(reopened.round.sessionEpoch, 1)
    assert.equal(reopened.room.state, 'active')
    assert.equal(reopened.room.activeRoundId, 'round-1')
    const updated = store.updateRound('room-1', current => {
      current.stages = [{ title: 'a', state: 'active' }]
      return { events: [] }
    })
    assert.equal(updated.stages[0].state, 'active')
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('finishing a round cancels its open assignments in the same transaction', () => {
  const { dir, store } = temp()
  try {
    store.writeRoom({ id: 'room-1', name: '工作室', roomType: 'studio', state: 'idle', activeRoundId: null, lastRoundId: null, members: [] })
    store.startWorkRound({ roomId: 'room-1', round: { id: 'round-1', roomId: 'room-1', ordinal: 1, status: 'active', goal: 'x', stages: [] } })
    store.writeAssignment({ id: 'as-1', roomId: 'room-1', workRoundId: 'round-1', stageIndex: 0, fromMemberId: 'planner', toMemberId: 'worker', reason: 'dispatch', brief: {} })
    store.finishWorkRound({ roomId: 'room-1', roundId: 'round-1', status: 'stopped', cancelAssignmentsReason: '停' })
    assert.equal(store.readAssignment('as-1').closeReason, 'cancelled')
    assert.ok(store.readEvents('room-1').some(event => event.type === 'assignment.closed'))
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('round-scoped handoff state is visible on the room view, and does not leak into the next round', () => {
  // 这些标记属于这一轮：留在房间上会跨轮生效（新一轮同一个步骤永远不催、旧检查永远作废）。
  const { dir, store } = temp()
  try {
    store.writeRoom({ id: 'room-1', name: '工作室', state: 'active', activeRoundId: 'round-1', members: [], roomType: 'studio' })
    store.writeWorkRound({ id: 'round-1', roomId: 'room-1', goal: 'g', stages: [{ title: '实现', kind: 'deliverable', state: 'active' }] })
    store.updateRound('room-1', current => {
      current.claimNudges = { 0: 1 }
      current.checkFloors = { c1: 1234 }
      current.stageRepairs = { 0: { attempts: 2 } }
      return { events: [] }
    })
    const view = store.readRoom('room-1')
    assert.deepEqual(view.claimNudges, { 0: 1 })
    assert.deepEqual(view.checkFloors, { c1: 1234 })
    // 合并修复的次数只在轮次上：读不到就等于“修复次数永远从 0 算”，冲突修复没有上限。
    assert.deepEqual(view.stageRepairs, { 0: { attempts: 2 } })

    // 写在轮次上，不是房间上：换一轮这些标记从零开始，不会跨轮生效。
    const rawRoom = JSON.parse(store.db.prepare('SELECT payload FROM room WHERE id = ?').get('room-1').payload)
    assert.equal(rawRoom.claimNudges, undefined)
    assert.equal(rawRoom.checkFloors, undefined)
    assert.equal(rawRoom.stageRepairs, undefined)
    const rawRound = JSON.parse(store.db.prepare('SELECT payload FROM work_round WHERE id = ?').get('round-1').payload)
    assert.deepEqual(rawRound.claimNudges, { 0: 1 })
    assert.deepEqual(rawRound.checkFloors, { c1: 1234 })
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('completion facts and the terminal state commit together', () => {
  const { dir, store } = temp()
  try {
    store.writeRoom({ id: 'room-1', roomType: 'studio', state: 'active', activeRoundId: 'round-1' })
    store.writeWorkRound({
      id: 'round-1',
      roomId: 'room-1',
      ordinal: 1,
      status: 'active',
      stages: [{ title: '实现', state: 'passed', clauseIds: ['c1'] }],
      plan: { contract: { revision: 1, hash: 'sha256:h', outcomes: [{ id: 'c1' }] } },
      obligations: [{ id: 'o1', kind: 'execute', state: 'open', semanticKey: 'execute:1:x', attempt: 1, ownerMemberId: 'worker' }],
    })
    const finished = store.finishWorkRound({
      roomId: 'room-1',
      roundId: 'round-1',
      status: 'completed',
      eventType: 'round.completed',
      idempotencyKey: 'round:round-1:completed',
      facts: [
        { type: 'obligation.completed', idempotencyKey: 'obligation:o1:completed', payload: { obligationId: 'o1', state: 'completed' } },
        { type: 'delivery.snapshot', idempotencyKey: 'delivery:round-1', payload: { contractRevision: 1, clauses: [] } },
      ],
    })
    assert.equal(finished.round.status, 'completed')
    const round = store.readWorkRound('round-1')
    assert.equal(round.status, 'completed')
    assert.equal(round.obligations[0].state, 'completed')
    assert.deepEqual(round.deliverySnapshot, { contractRevision: 1, clauses: [] })
    assert.equal(store.readFacts('room-1', { type: 'delivery.snapshot' }).length, 1)
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a repeated completion does not write the completion facts twice', () => {
  const { dir, store } = temp()
  try {
    store.writeRoom({ id: 'room-1', roomType: 'studio', state: 'active', activeRoundId: 'round-1' })
    store.writeWorkRound({ id: 'round-1', roomId: 'room-1', status: 'active' })
    const options = {
      roomId: 'room-1',
      roundId: 'round-1',
      status: 'completed',
      eventType: 'round.completed',
      idempotencyKey: 'round:round-1:completed',
      facts: [{ type: 'delivery.snapshot', idempotencyKey: 'delivery:round-1', payload: { clauses: [] } }],
    }
    store.finishWorkRound(options)
    const second = store.finishWorkRound(options)
    assert.equal(second.duplicate, true)
    assert.equal(store.readFacts('room-1', { type: 'delivery.snapshot' }).length, 1)
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a reopened round completes again on the next delivery attempt', () => {
  const { dir, store } = temp()
  try {
    store.writeRoom({ id: 'room-1', roomType: 'studio', state: 'active', activeRoundId: 'round-1' })
    store.writeWorkRound({ id: 'round-1', roomId: 'room-1', status: 'active', stages: [{ title: '实现', state: 'passed' }] })
    store.finishWorkRound({
      roomId: 'room-1',
      roundId: 'round-1',
      status: 'completed',
      eventType: 'round.completed',
      idempotencyKey: 'round-complete:round-1:e0',
      facts: [{ type: 'delivery.snapshot', idempotencyKey: 'delivery:round-1:e0', payload: { attempt: 1 } }],
    })
    const reopened = store.reopenWorkRound({ roomId: 'room-1', roundId: 'round-1' })
    assert.equal(reopened.round.status, 'active')
    assert.equal(reopened.round.sessionEpoch, 1)
    const second = store.finishWorkRound({
      roomId: 'room-1',
      roundId: 'round-1',
      status: 'completed',
      eventType: 'round.completed',
      idempotencyKey: 'round-complete:round-1:e1',
      facts: [{ type: 'delivery.snapshot', idempotencyKey: 'delivery:round-1:e1', payload: { attempt: 2 } }],
    })
    assert.equal(second.duplicate, undefined)
    assert.equal(second.round.status, 'completed')
    // 两次交付各留一份快照；最新一份是这一轮的交付记录。
    const snapshots = store.readFacts('room-1', { type: 'delivery.snapshot' })
    assert.deepEqual(snapshots.map(fact => fact.payload.attempt), [1, 2])
    assert.deepEqual(store.readWorkRound('round-1').deliverySnapshot, { attempt: 2 })
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an idle report does not count as activity, so the same state reports once', () => {
  const { dir, store } = temp()
  try {
    store.writeRoom({ id: 'room-1', roomType: 'studio', state: 'active', activeRoundId: 'round-1' })
    store.writeWorkRound({
      id: 'round-1', roomId: 'room-1', status: 'active', updatedAt: 1_000,
      stages: [{ title: '实现', state: 'active' }],
    })
    assert.ok(idleRoundOf({ room: store.readRoom('room-1'), now: 61_000 }))
    store.updateRound('room-1', view => {
      view.idleReportedAt = view.workRound.updatedAt
      return { events: [] }
    }, { touch: false })
    const reported = store.readRoom('room-1')
    assert.equal(reported.workRound.updatedAt, 1_000)
    assert.equal(reported.idleReportedAt, 1_000)
    assert.equal(idleRoundOf({ room: reported, now: 10 * 60_000 }), null)
    // 业务写入刷新 updatedAt：同一轮再次空转是新状态，可以再报一次。
    store.updateRound('room-1', view => {
      view.goal = '换一个目标再试'
      return { events: [] }
    })
    assert.notEqual(store.readRoom('room-1').workRound.updatedAt, 1_000)
    assert.notEqual(idleRoundOf({ room: store.readRoom('room-1'), now: Date.now() + 61_000 }), null)
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('finishing with facts refuses to run without a projection port', () => {
  // 只写事实、不做投影等于半状态：投影端口没接上时，连事实都不该写。
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(`
      CREATE TABLE work_round (id TEXT PRIMARY KEY, room_id TEXT, project_id TEXT, ordinal INTEGER, status TEXT, payload TEXT NOT NULL, version INTEGER, created_at INTEGER, updated_at INTEGER);
      CREATE TABLE room (id TEXT PRIMARY KEY, payload TEXT NOT NULL, version INTEGER);
      CREATE TABLE work_item (id TEXT PRIMARY KEY, room_id TEXT, round_id TEXT, status TEXT, lease_until INTEGER, updated_at INTEGER);
    `)
    db.prepare('INSERT INTO work_round (id, room_id, ordinal, status, payload, version, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('round-1', 'room-1', 1, 'active', JSON.stringify({ id: 'round-1', roomId: 'room-1', ordinal: 1, status: 'active' }), 1, 1)
    db.prepare('INSERT INTO room (id, payload, version) VALUES (?, ?, ?)')
      .run('room-1', JSON.stringify({ id: 'room-1', state: 'active', activeRoundId: 'round-1' }), 1)
    let wroteFacts = false
    const lifecycle = createRoundLifecycleStore({
      db,
      readRoom: () => null,
      writeWorkRound: () => null,
      readWorkRound: () => null,
      insertEvent: () => null,
      mirrorEvent: () => {},
      writeFacts: () => { wroteFacts = true; return [] },
      // projectFacts 故意不接
    })
    assert.throws(() => lifecycle.finishWorkRound({
      roomId: 'room-1',
      roundId: 'round-1',
      status: 'completed',
      facts: [{ type: 'delivery.snapshot', payload: { clauses: [] } }],
    }), /事实投影端口没有接上/)
    assert.equal(wroteFacts, false)
    assert.equal(db.prepare('SELECT status FROM work_round WHERE id = ?').get('round-1').status, 'active')
  } finally {
    db.close()
  }
})

test('a fresh round keeps its zero watermark when the store reopens', () => {
  const { dir, store } = temp()
  try {
    store.writeRoom({
      id: 'room-1', name: '工作室', state: 'active', activeRoundId: 'round-1',
      members: [], roomType: 'studio',
    })
    store.writeWorkRound({ id: 'round-1', roomId: 'room-1', goal: '水位', stages: [] })
    store.appendEvent('room-1', 'state.violation', { violations: [] })
  } finally {
    store.db.close()
  }
  try {
    const reopened = createStore({ dataDir: dir })
    try {
      // 启动时只给“刚补列”的老库回填，不能把新轮次的 0 水位标成已应用完。
      assert.equal(reopened.readWorkRound('round-1').appliedSeq, 0)
    } finally {
      reopened.db.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('starting a round writes a full round.started snapshot and moves the watermark', () => {
  const { dir, store } = temp()
  try {
    store.writeRoom({
      id: 'room-1', name: '工作室', state: 'active', members: [], roomType: 'studio',
    })
    const started = store.startWorkRound({
      roomId: 'room-1',
      round: { id: 'round-1', roomId: 'room-1', goal: '开工', stages: [{ title: '实现', state: 'active' }] },
    })
    assert.ok(started !== null)
    const round = store.readWorkRound('round-1')
    assert.ok(round.appliedSeq > 0)
    const event = store.db.prepare('SELECT v, payload FROM room_event WHERE room_id = ? AND type = ?').get('room-1', 'round.started')
    assert.equal(event.v, 2)
    const payload = JSON.parse(event.payload)
    assert.equal(payload.snapshot.id, 'round-1')
    assert.equal(payload.snapshot.stages[0].title, '实现')
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
