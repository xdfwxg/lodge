import assert from 'node:assert/strict'
import test from 'node:test'
import { TASK_PACKAGE_SCHEMA_VERSION, contractLimitsOf, taskContentHashOf, taskPackageOf } from './task-package.js'

const room = {
  id: 'room-1',
  roomType: 'studio',
  repoPath: '/tmp/task-package-room',
  goal: '把导出做出来',
  constraints: ['只改导出'],
  stages: [{
    title: '实现导出',
    state: 'active',
    kind: 'deliverable',
    behavior: 'change',
    deliverable: '导出按钮能用',
    clauseIds: ['c1'],
  }],
  plan: {
    done: ['导出按钮能用'],
    contract: {
      outcomes: [
        {
          id: 'c1',
          statement: '导出按钮能用',
          observable: '点导出会下载 CSV',
          acceptance: { kind: 'evidence', examples: [{ input: '点导出', expect: '下载 CSV' }] },
        },
        { id: 'c2', statement: '别的阶段才做', observable: '不做' },
      ],
      boundaries: ['只改导出'],
      nonGoals: ['不做移动端'],
      assumptions: ['浏览器支持下载'],
    },
  },
  members: [{
    id: 'worker',
    name: '执行官',
    permissions: { read: true, write: true, exec: false },
  }],
  workspace: { capabilities: { vcs: 'git' } },
  workRound: {
    id: 'round-1',
    sessionEpoch: 0,
    inputs: {
      groups: ['g1'],
      files: [{ inputId: 'g1', name: 'a.png', mime: 'image/png', sha256: 'hash-a', path: '/local/a.png' }],
    },
  },
}

test('the base task package carries goal, inputs, acceptance and evidence from the room', () => {
  const before = JSON.stringify(room)
  const pkg = taskPackageOf({
    room,
    memberId: 'worker',
    messages: [{ id: 'm1', seq: 3, kind: 'chat', authorId: 'you', text: '开始' }],
    workPackage: { title: '导出', files: ['src/export.js'], clauseIds: ['c1'] },
  })

  assert.deepEqual(pkg.identity, {
    roomId: 'room-1',
    roundId: 'round-1',
    stageIndex: 0,
    memberId: 'worker',
    assignmentId: '',
    turnId: '',
  })
  assert.equal(pkg.goal, '把导出做出来')
  assert.deepEqual(pkg.stage, {
    title: '实现导出',
    deliverable: '导出按钮能用',
    kind: 'deliverable',
    behavior: 'change',
    clauseIds: ['c1'],
    dependsOn: [],
  })
  assert.deepEqual(pkg.workPackage, { title: '导出', files: ['src/export.js'], clauseIds: ['c1'] })
  // 只带当前阶段的契约条目，边界/非目标/假设原样来自房间。
  assert.deepEqual(pkg.acceptance.map(item => item.id), ['c1'])
  assert.deepEqual(pkg.acceptance[0].acceptance.examples, [{ input: '点导出', expect: '下载 CSV' }])
  assert.deepEqual(pkg.contract, {
    boundaries: ['只改导出'],
    nonGoals: ['不做移动端'],
    assumptions: ['浏览器支持下载'],
  })
  // 输入只带身份，不把产品本地路径塞进任务包。
  assert.deepEqual(pkg.inputs, [{
    inputId: 'g1',
    name: 'a.png',
    mime: 'image/png',
    sha256: 'hash-a',
    index: 0,
  }])
  assert.equal(pkg.environment.workspace, 'worker')
  assert.deepEqual(pkg.environment.tools, ['read', 'write'])
  assert.equal(pkg.environment.capabilities.workspace.vcs, 'git')
  // 房间事实还没检查过渲染时是 unknown，不是“没有”。
  assert.deepEqual(pkg.environment.capabilities.render, { svg: 'unknown', html: 'unknown', raster: 'unknown' })
  assert.equal(pkg.history.scope, 'studio:round-1:0')
  assert.equal(pkg.history.transcript.path, '/tmp/task-package-room/.crew/rooms/room-1/transcript.jsonl')
  assert.match(pkg.history.brief, /房间目标：把导出做出来/)
  assert.equal(pkg.evidence.proof.kind, 'command')
  assert.match(pkg.evidence.proof.note, /只能读交付仓库里的文件/)
  // 三份提示词要用的位置事实也只从这里取。
  assert.equal(pkg.stages[0].heading, '第 1 步「实现导出」')
  assert.equal(pkg.stages[0].number, 1)
  assert.deepEqual(pkg.requirements.map(item => item.id), ['c1'])
  assert.equal(pkg.remainingDeliverableCount, 0)
  assert.deepEqual(pkg.done, ['导出按钮能用'])
  assert.deepEqual(pkg.constraints, ['只改导出'])
  assert.equal(pkg.packageSchemaVersion, TASK_PACKAGE_SCHEMA_VERSION)
  assert.match(pkg.taskContentHash, /^sha256:[0-9a-f]{64}$/)
  assert.equal(pkg.taskContent.schemaVersion, TASK_PACKAGE_SCHEMA_VERSION)
  assert.equal('memberId' in pkg.taskContent, false)
  assert.equal('assignmentId' in pkg.taskContent, false)
  assert.equal('workPackage' in pkg.taskContent, false)
  assert.equal(JSON.stringify(room), before, 'task package 不能改房间')
})

test('the task content hash is the same for every role and attempt', () => {
  const worker = taskPackageOf({
    room,
    memberId: 'worker',
    stageIndex: 0,
    assignmentId: 'a-1',
    turnId: 't-1',
    workPackage: { title: '导出', files: ['src/export.js'], clauseIds: ['c1'] },
  })
  const verifier = taskPackageOf({
    room,
    memberId: 'verifier',
    stageIndex: 0,
    assignmentId: 'a-2',
    turnId: 't-2',
  })
  const retry = taskPackageOf({
    room,
    memberId: 'worker',
    stageIndex: 0,
    assignmentId: 'a-3',
    turnId: 't-3',
    workPackage: { title: '改一个文件名', files: ['src/export.js'], clauseIds: ['c1'] },
  })
  assert.equal(worker.taskContentHash, verifier.taskContentHash)
  assert.equal(worker.taskContentHash, retry.taskContentHash)
})

test('display fields and stage state do not change the task content hash', () => {
  const active = taskPackageOf({ room, memberId: 'worker', stageIndex: 0 })
  const passed = taskPackageOf({
    room: { ...room, stages: [{ ...room.stages[0], state: 'passed' }] },
    memberId: 'worker',
    stageIndex: 0,
  })
  assert.equal(active.taskContentHash, passed.taskContentHash)
})

test('the task content hash changes with the task, not with the run', () => {
  const before = taskPackageOf({ room, memberId: 'worker', stageIndex: 0 })
  const changed = taskPackageOf({
    room: {
      ...room,
      plan: {
        ...room.plan,
        contract: {
          ...room.plan.contract,
          outcomes: [
            { ...room.plan.contract.outcomes[0], statement: '导出按钮必须能下载 CSV' },
            room.plan.contract.outcomes[1],
          ],
        },
      },
    },
    memberId: 'worker',
    stageIndex: 0,
  })
  assert.notEqual(before.taskContentHash, changed.taskContentHash)
})

test('canonical JSON makes key order irrelevant to the hash', () => {
  assert.equal(
    taskContentHashOf({ b: 1, a: { y: 2, x: 1 } }),
    taskContentHashOf({ a: { x: 1, y: 2 }, b: 1 }),
  )
})

test('planner-only facts live in the package too', () => {
  const pkg = taskPackageOf({
    room: {
      id: 'room-plan',
      roomType: 'studio',
      goal: '做发布检查',
      stages: [],
      members: [],
      plan: null,
      sharedMemory: [{ goal: '上次', contract: { revision: 2, outcomes: [] } }],
    },
    engines: [{ id: 'pi', available: true }],
    checks: [{ command: 'npm test', status: 'passed' }],
    historyNotes: '相关历史：上次先做最小版本',
  })
  assert.deepEqual(pkg.planning.engines, [{ id: 'pi', available: true }])
  assert.deepEqual(pkg.planning.checks, [{ command: 'npm test', status: 'passed' }])
  assert.equal(pkg.planning.priorContracts.length, 1)
  assert.match(pkg.history.notes, /上次先做最小版本/)
})

test('contract limits are one predicate for prompt and gate-context', () => {
  assert.deepEqual(contractLimitsOf({
    boundaries: ['只改导出'],
    nonGoals: [],
    assumptions: ['浏览器支持下载'],
  }), {
    boundaries: ['只改导出'],
    assumptions: ['浏览器支持下载'],
  })
  assert.equal(contractLimitsOf(null), null)
  assert.equal(contractLimitsOf({ boundaries: [], nonGoals: [], assumptions: [] }), null)
})

test('a package without a contract still carries stage, inputs and proof', () => {
  const pkg = taskPackageOf({
    room: {
      ...room,
      plan: { done: ['导出按钮能用'] },
    },
    memberId: 'worker',
  })
  assert.equal(pkg.contract, null)
  assert.deepEqual(pkg.acceptance, [])
  assert.equal(pkg.stage.title, '实现导出')
  assert.equal(pkg.evidence.proof.kind, 'command')
})


test('vision is member-specific and stays out of the task identity', () => {
  const seeing = {
    ...room,
    members: [
      { id: 'worker', name: '执行官', role: 'worker', body: { capabilities: { images: true, imagesChecked: true } } },
      { id: 'verifier', name: '验收员', role: 'verifier', body: { capabilities: { images: false, imagesChecked: true } } },
    ],
  }
  const worker = taskPackageOf({ room: seeing, memberId: 'worker' })
  const verifier = taskPackageOf({ room: seeing, memberId: 'verifier' })
  assert.equal(worker.environment.capabilities.vision, 'available')
  assert.equal(verifier.environment.capabilities.vision, 'unavailable')
  // 同一阶段交给不同成员必须是同一个任务：vision/role 不进 taskContent。
  assert.equal(worker.taskContentHash, verifier.taskContentHash)
  assert.equal('vision' in worker.taskContent.environment.capabilities, false)
})

test('the room render capability is a task-package fact', () => {
  const render = { svg: true, html: true, raster: true }
  const pkg = taskPackageOf({ room: { ...room, render }, memberId: 'worker' })
  const states = { svg: 'available', html: 'available', raster: 'available' }
  assert.deepEqual(pkg.environment.capabilities.render, states)
  // 房间级能力落进带 hash 的任务内容；成员级字段（vision/role）不进来。
  assert.deepEqual(pkg.taskContent.environment.capabilities.render, states)
  assert.equal('vision' in pkg.taskContent.environment.capabilities, false)
  assert.equal('role' in pkg.taskContent.environment.capabilities, false)
})

test('a rework package is narrowed to the requirements still open', () => {
  const twoClauses = {
    ...room,
    stages: [{ ...room.stages[0], clauseIds: ['c1', 'c2'] }],
  }
  const full = taskPackageOf({ room: twoClauses, memberId: 'worker', stageIndex: 0 })
  assert.deepEqual(full.acceptance.map(item => item.id), ['c1', 'c2'])
  assert.equal(full.focusClauseIds, null)

  const focused = taskPackageOf({
    room: twoClauses,
    memberId: 'worker',
    stageIndex: 0,
    focusClauseIds: ['c2'],
  })
  // 返工范围只影响渲染；验收清单和任务身份仍是整步的，收据和 manifest 才对得上。
  assert.deepEqual(focused.focusClauseIds, ['c2'])
  assert.deepEqual(focused.acceptance.map(item => item.id), ['c1', 'c2'])
  assert.deepEqual(focused.requirements.map(item => item.id), ['c1', 'c2'])
  assert.deepEqual(focused.stage.clauseIds, ['c1', 'c2'])
  assert.equal(focused.taskContentHash, full.taskContentHash)

  // 契约改版后旧 focus id 可能已经不在这一步：不能把返工包变成空包。
  const stale = taskPackageOf({
    room: twoClauses,
    memberId: 'worker',
    stageIndex: 0,
    focusClauseIds: ['removed'],
  })
  assert.deepEqual(stale.acceptance.map(item => item.id), ['c1', 'c2'])
  assert.equal(stale.focusClauseIds, null)
})
