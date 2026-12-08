import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createStore } from '../../../store.js'
import { isOpenAssignment, isWorkAssignment } from '../../../assignments.js'
import { decideResume } from '../plan/resume-decision.js'
import { resumeBodyOf } from './resume.js'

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
