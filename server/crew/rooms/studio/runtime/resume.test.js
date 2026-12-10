import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createStore } from '../../../store.js'
import { isOpenAssignment, isWorkAssignment } from '../../../assignments.js'
import { decideResume } from '../plan/resume-decision.js'
import { createResume, resumeBodyOf } from './resume.js'

test('resuming an acted member resends the complete task package', () => {
  const body = resumeBodyOf({
    prompt: '阶段 2「实现」。合同：第 3 版。工作包：src/a.js；只改这些文件。',
  })
  assert.match(body, /继续刚才没做完的部分/)
  assert.match(body, /完整的任务包/)
  assert.match(body, /合同：第 3 版/)
  assert.match(body, /src\/a\.js/)
})

test('a resume without a stored package still says what to do', () => {
  const body = resumeBodyOf({ prompt: '' })
  assert.match(body, /继续刚才没做完的部分/)
  assert.doesNotMatch(body, /完整的任务包/)
})

test('a resume after a contract amendment re-renders the prompt instead of resending the old one', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'lodge-resume-revision-'))
  try {
    const store = createStore({ dataDir })
    const room = {
      id: 'room-revision',
      kind: 'room',
      name: '续接改版',
      goal: '做出 a.txt',
      roomType: 'studio',
      state: 'active',
      live: true,
      plan: {
        contract: {
          revision: 2,
          outcomes: [{ id: 'c1', statement: 'a.txt 存在', acceptance: { kind: 'evidence', examples: [] } }],
        },
        done: ['a.txt 存在'],
      },
      stages: [{
        title: '实现',
        kind: 'deliverable',
        state: 'active',
        deliverable: 'a.txt',
        clauseIds: ['c1'],
        contractRevision: 2,
        assignees: ['w'],
      }],
      members: [{ id: 'w', name: '执行官', role: 'worker', roleKind: 'executor' }],
      workers: ['w'],
      verifiers: [],
      version: 1,
    }
    store.writeRoom(room)
    store.writeAssignment({
      id: 'as-revision',
      roomId: room.id,
      stageIndex: 0,
      fromMemberId: 'planner',
      toMemberId: 'w',
      reason: 'dispatch',
      brief: { prompt: '旧提示词：合同：第 1 版' },
      evidenceIds: [],
      parentAssignmentId: null,
      // 派发时看的是第 1 版；现在房间已经是第 2 版。
      context: { contractRevision: 1 },
      createdAt: Date.now(),
      sentAt: null,
      submittedAt: null,
      closedAt: null,
      closeReason: null,
      deliveryFailedAt: null,
      updatedAt: Date.now(),
    })
    const sent = []
    const resume = createResume({
      store,
      roomId: room.id,
      emit: () => {},
      sendToMember: async (...args) => { sent.push(args) },
      integrator: { enqueue: () => {}, integrate: () => {} },
      review: { request: async () => {} },
      stageStarter: { startStage: async () => {} },
      markResultReady: async () => {},
    })
    await resume()
    assert.equal(sent.length, 1)
    const text = sent[0][1]
    assert.doesNotMatch(text, /第 1 版/)
    assert.match(text, /第 2 版/)
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('a resume without the goal is held and leaves a facts-missing fact', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'lodge-resume-facts-'))
  try {
    const store = createStore({ dataDir })
    const room = {
      id: 'room-facts',
      kind: 'room',
      name: '续接缺事实',
      // 目标空着：续接要发的完整任务包缺第一块，平台不发，让房间停在原地等人补。
      goal: '',
      roomType: 'studio',
      state: 'active',
      live: true,
      stages: [{
        title: '实现',
        kind: 'deliverable',
        state: 'active',
        deliverable: 'a.txt',
        clauseIds: [],
        assignees: ['w'],
      }],
      members: [{ id: 'w', name: '执行官', role: 'worker', roleKind: 'executor' }],
      workers: ['w'],
      verifiers: [],
      version: 1,
    }
    store.writeRoom(room)
    store.writeAssignment({
      id: 'as-facts',
      roomId: room.id,
      stageIndex: 0,
      fromMemberId: 'planner',
      toMemberId: 'w',
      reason: 'dispatch',
      brief: { prompt: '改一下 a.txt' },
      evidenceIds: [],
      parentAssignmentId: null,
      context: {},
      createdAt: Date.now(),
      sentAt: null,
      submittedAt: null,
      closedAt: null,
      closeReason: null,
      deliveryFailedAt: null,
      updatedAt: Date.now(),
    })
    const sent = []
    const resume = createResume({
      store,
      roomId: room.id,
      emit: () => {},
      sendToMember: async (...args) => { sent.push(args) },
      integrator: { enqueue: () => {}, integrate: () => {} },
      review: { request: async () => {} },
      stageStarter: { startStage: async () => {} },
      markResultReady: async () => {},
    })
    await resume()
    assert.equal(sent.length, 0)
    const missing = store.readEvents(room.id).find(event => (
      event.type === 'turn.facts_missing' &&
      event.payload?.kind === 'dispatch' &&
      event.payload?.memberId === 'w'
    ))
    assert.notEqual(missing, undefined)
    assert.deepEqual(missing.payload.missing, ['goal'])
    assert.equal(missing.payload.owner, 'user')
    // 通知里说人话，并说清下一步谁补；不出现 goal 这类内部键。
    const notice = store.readMessages(room.id).find(message => message.meta?.facts_missing === true)
    assert.match(notice.text, /目标原话/)
    assert.match(notice.text, /目标补齐后继续/)
    assert.doesNotMatch(notice.text, /\bgoal\b/)
    assert.doesNotMatch(notice.text, /你/)
    // 同一个缺口连续重试只留一条：续接会重跑，时间线不能每跑一次多一条。
    await resume()
    assert.equal(store.readMessages(room.id).filter(message => message.meta?.facts_missing === true).length, 1)
    assert.equal(store.readEvents(room.id).filter(event => event.type === 'turn.facts_missing').length, 1)
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('a SIGKILLed process leaves a room and dispatch that can be resumed', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'lodge-kill-restart-'))
  const storeUrl = new URL('../../../store.js', import.meta.url).href
  const room = {
    id: 'room-kill',
    kind: 'room',
    name: '重启演练',
    goal: '改一个文件',
    roomType: 'studio',
    state: 'active',
    live: true,
    stages: [{ title: '实现', kind: 'deliverable', state: 'active', assignees: ['w'] }],
    members: [{ id: 'w', name: '执行官', role: 'worker', roleKind: 'executor' }],
    workers: ['w'],
    verifiers: [],
    version: 1,
  }
  const assignment = {
    id: 'as-kill',
    roomId: room.id,
    stageIndex: 0,
    fromMemberId: 'planner',
    toMemberId: 'w',
    reason: 'dispatch',
    brief: { prompt: '改一下 a.txt' },
    evidenceIds: [],
    parentAssignmentId: null,
    context: {},
    createdAt: Date.now(),
    sentAt: null,
    submittedAt: null,
    closedAt: null,
    closeReason: null,
    deliveryFailedAt: null,
    updatedAt: Date.now(),
  }
  const script = [
    `import { createStore } from ${JSON.stringify(storeUrl)}`,
    `const store = createStore({ dataDir: ${JSON.stringify(dataDir)} })`,
    `store.writeRoom(${JSON.stringify(room)})`,
    `store.writeAssignment(${JSON.stringify(assignment)})`,
    // 模拟进程在半途被杀：没有清理、没有收口，只留下已经提交的状态。
    `process.kill(process.pid, 'SIGKILL')`,
  ].join('\n')
  try {
    const killed = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      timeout: 10_000,
    })
    assert.equal(killed.signal, 'SIGKILL')
    // 新进程从同一份库里恢复：房间和那条没交回的派发都还在，续接能认出它。
    const store = createStore({ dataDir })
    const restored = store.readRoom(room.id)
    assert.equal(restored?.state, 'active')
    const open = store.readAssignments(room.id, { stage: 0, limit: 500 })
      .filter(isWorkAssignment)
      .filter(isOpenAssignment)
    const decision = decideResume({
      room: restored,
      workers: ['w'],
      messages: [],
      evidence: [],
      dispatch: { stage: 0, workers: ['w'], failed: [] },
      openAssignments: open,
      stageIndex: 0,
      stage: restored.stages[0],
    })
    assert.equal(decision.action, 'assignments')
    assert.equal(decision.items[0].memberId, 'w')
  } finally {
    rmSync(dataDir, { recursive: true, force: true })
  }
})
