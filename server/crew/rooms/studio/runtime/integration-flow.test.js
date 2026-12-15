import assert from 'node:assert/strict'
import test from 'node:test'
import { rejectMeta, makeRoom, fakeStore } from './live-turn-fixtures.test.js'
import { createHandoff } from '../delivery/handoff.js'
import { createStageIntegrator } from '../delivery/integration.js'
import { createStageStarter } from './stage.js'
import { createLiveTurns } from './turns.js'
import { registerWorkspaceProvider } from '../../../workspace/index.js'

test('a merged result at the same head does not write a second result', async () => {
  registerWorkspaceProvider('test-same-head', {
    capabilities: () => ({ merge: true, candidate: false, vcs: 'git' }),
    integrate: () => ({ ok: true }),
    head: () => 'same-head',
  })
  const room = makeRoom({
    workspace: { provider: 'test-same-head' },
    repoPath: '/integration',
    primaryBranch: 'crew/abc/integration',
    branches: { executor: 'crew/abc/executor' },
    worktrees: { executor: '/worker' },
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    authorId: 'system',
    text: '结果已经好了。',
    meta: { kind: 'result', stage: 0, head: 'same-head', changedFiles: ['a.txt'], reviewRequested: true },
  })
  const integrator = createStageIntegrator({
    store,
    roomId: 'room-1',
    emit: () => {},
    markProgress: () => {},
    requestReview: async () => {},
  })
  await integrator.integrate({ stageIndex: 0, workers: ['executor'], base: 'base', turnId: 't1' })
  const results = store.messages.filter(message => message.kind === 'evidence' && message.meta?.kind === 'result')
  assert.equal(results.length, 1, '同一个 head 只留一份结果，不重复请验收')
})

test('an exhausted rework budget asks the human instead of reworking again', async () => {
  const room = makeRoom({
    leadMemberId: 'planner',
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-plan', name: 'Planner' } },
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec', name: 'Exec' } },
      { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', ref: 'bot-ver', name: 'Verifier' } },
    ],
    workers: ['executor'],
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'verdict', authorId: 'verifier', text: 'REJECT', meta: rejectMeta(0),
  })
  for (const at of [1, 2, 3]) {
    store.appendMessage('room-1', {
      kind: 'rework', authorId: 'system', text: `重做 ${at}`, meta: { stage: 0, source: 'planner' },
    })
  }
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
  })
  await turns.captureTurn({ reply: '返工\n再改一次', turnId: 't-lead-budget', toolCalls: 0 }, 'bot-plan')
  assert.equal(room.lastPlannerDecision.kind, 'human')
  assert.equal(room.lastPlannerDecision.judgment.source, 'policy')
  assert.match(room.lastPlannerDecision.judgment.actionRequired, /重做次数/)
  assert.equal(store.messages.filter(message => message.kind === 'rework' && message.meta?.stage === 0).length, 3)
  assert.ok(store.events.some(event => event.type === 'handoff.human'))
})

test('result evidence comes from the acting member worktree, not the room integration path', async () => {
  registerWorkspaceProvider('test-result-path', {
    capabilities: () => ({ candidate: false, vcs: 'git' }),
    changes: async ({ path }) => ({
      files: path === '/worker' ? ['worker.txt'] : [],
      diff: '',
      status: '',
    }),
    head: ({ path }) => (path === '/worker' ? 'worker-head' : 'integration-head'),
  })
  const room = makeRoom({
    workspace: { provider: 'test-result-path' },
    repoPath: '/integration',
    worktrees: { executor: '/worker', verifier: '/verifier' },
  })
  const store = fakeStore(room)
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
  })
  await turns.captureTurn({ turnId: 't-member-path', reply: '做完了', toolCalls: 1 }, 'bot-exec')
  await new Promise(resolve => setTimeout(resolve, 50))
  const evidence = store.messages.find(message => message.kind === 'evidence' && message.meta?.kind === 'result')
  assert.ok(evidence)
  assert.equal(evidence.meta.repoPath, '/worker')
  assert.deepEqual(evidence.meta.files, ['worker.txt'])
})

test('a turn that started before the work stage began is not stage evidence', async () => {
  const room = makeRoom({
    stages: [
      { title: '目标对齐', kind: 'decision', spine: true, state: 'passed' },
      { title: 'impl', kind: 'deliverable', state: 'active', deliverable: 'ship it', activatedAt: 20_000 },
    ],
  })
  const store = fakeStore(room)
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
  })
  // 对齐阶段被 @ 醒的执行官在阶段确认后才结束；它说的是“等你确认”，不是第一步的产出。
  await turns.captureTurn({
    reply: '口径没问题，等你确认阶段后我就开始。',
    turnId: 't-align-echo',
    toolCalls: 0,
    at: 16_000,
    durationMs: 9_000,
  }, 'bot-exec')
  assert.ok(!store.messages.some(message => message.kind === 'evidence'))
  assert.ok(store.messages.some(message => /旧回合结果已忽略/.test(message.text ?? '')))
  assert.ok(store.events.some(event => event.type === 'turn.stale' && event.payload.reason === 'stage-started'))
})

test('a merge conflict is left for the human instead of being auto-reworked', async () => {
  const room = makeRoom({
    leadMemberId: 'planner',
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-plan', name: 'Planner' } },
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec', name: 'Exec' } },
      { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', ref: 'bot-ver', name: 'Verifier' } },
    ],
    workers: ['executor'],
  })
  room.mergeConflict = { stage: 0, files: ['shared.txt'] }
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'verdict', authorId: 'verifier', text: 'REJECT', meta: rejectMeta(0),
  })
  const sent = []
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      sent.push({ memberId, prompt })
      return { messageId: `m${sent.length}` }
    },
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
  })
  await turns.captureTurn({ reply: '返工\n把 shared.txt 改成 alpha', turnId: 't-lead-3', toolCalls: 0 }, 'bot-plan')
  assert.equal(sent.length, 0)
  assert.equal(room.mergeConflict.stage, 0)
  assert.equal(room.lastPlannerDecision.kind, 'rework')
})

test('the integrator settles the last worker and turns queue failures into room messages', async () => {
  const room = makeRoom()
  const store = fakeStore(room)
  for (const worker of ['a', 'b']) {
    store.writeAssignment({
      id: `as-${worker}`,
      roomId: 'room-1',
      stageIndex: 0,
      fromMemberId: 'planner',
      toMemberId: worker,
      reason: 'dispatch',
      brief: {},
      submittedAt: 1,
      context: { base: 'base' },
      createdAt: 1,
      updatedAt: 1,
    })
  }
  const integrator = createStageIntegrator({
    store,
    roomId: 'room-1',
    emit: () => {},
    markProgress: () => {},
    requestReview: async () => {},
    run: async () => ({ exit: 0 }),
  })
  store.updateAssignment('as-b', assignment => { assignment.submittedAt = null; assignment.sentAt = 1; return true })
  assert.equal(integrator.settle('a', 't1', false), null)
  store.updateAssignment('as-b', assignment => { assignment.submittedAt = 2; return true })
  const done = integrator.settle('b', 't2', false)
  assert.deepEqual(done.workers, ['a', 'b'])
  assert.equal(done.base, 'base')
  await integrator.enqueue(async () => { throw new Error('boom') })
  assert.match(store.messages.at(-1).text, /合改动时出了点问题/)
  assert.equal(store.messages.at(-1).meta?.detail, 'boom')
})

test('parallel dispatch wakes every assignee and tracks pending seats', async () => {
  registerWorkspaceProvider('test-live-parallel', {
    capabilities: () => ({ candidate: false, merge: true, isolation: 'worktree' }),
    head: () => 'base',
  })
  const room = makeRoom({
    workspace: { provider: 'test-live-parallel' },
    repoPath: '/repo',
    orchestration: 'parallel',
    workers: ['executor', 'executor-2'],
    members: [
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec', name: 'Exec' } },
      { "id": "executor-2", "name": "执行官 2", "role": "worker", "roleKind": "executor", body: {"kind":"base","name":"Exec2"} },
    ],
  })
  const store = fakeStore(room)
  const prompts = []
  const sendToMember = async (memberId, prompt) => {
    prompts.push({ memberId, prompt })
    return { messageId: `m-${memberId}` }
  }
  const handoff = createHandoff({ store, roomId: 'room-1', sendToMember, emit: () => {} })
  const starter = createStageStarter({
    store,
    roomId: 'room-1',
    emit: () => {},
    handoff,
    sendToMember,
    integrate: async () => {},
    enqueue: task => task(),
  })
  await starter.startStage(room, 0)
  assert.deepEqual(prompts.map(item => item.memberId), ['executor', 'executor-2'])
  assert.match(prompts[0].prompt, /自己的 worktree/)
  assert.match(prompts[0].prompt, /自己的 worktree/)
  assert.match(prompts[1].prompt, /自己的 worktree/)
  const assignments = store.readAssignments('room-1')
  assert.deepEqual(assignments.map(assignment => assignment.toMemberId), ['executor', 'executor-2'])
  assert.deepEqual(assignments.filter(assignment => assignment.sentAt != null && assignment.submittedAt == null && assignment.closedAt == null).map(assignment => assignment.toMemberId), ['executor', 'executor-2'])
  assert.equal(assignments[0].context.base, 'base')
  assert.equal(room.stageDispatch, undefined)
})

test('a stage refuses to dispatch without a member workspace', async () => {
  registerWorkspaceProvider('test-no-workspace', {
    capabilities: () => ({ candidate: false, merge: true, isolation: 'worktree' }),
    head: () => 'base',
  })
  const room = makeRoom({
    workspace: { provider: 'test-no-workspace' },
    worktrees: {},
  })
  const store = fakeStore(room)
  let prompts = 0
  const sendToMember = async () => {
    prompts += 1
    return { messageId: 'm' }
  }
  const starter = createStageStarter({
    store,
    roomId: 'room-1',
    emit: () => {},
    handoff: createHandoff({ store, roomId: 'room-1', sendToMember, emit: () => {} }),
    sendToMember,
    integrate: async () => {},
    enqueue: task => task(),
  })
  await assert.rejects(() => starter.startStage(room, 0), /no workspace/)
  assert.equal(prompts, 0)
  assert.ok(store.events.some(event => (
    event.type === 'dispatch.context_unwritten' && event.payload.reason === 'no_workspace'
  )))
})

test('retrying one branch revives the cancelled sibling on the same stage', async () => {
  registerWorkspaceProvider('test-live-parallel-revive', {
    capabilities: () => ({ candidate: false, merge: true, isolation: 'worktree' }),
    head: () => 'base',
  })
  const room = makeRoom({
    workspace: { provider: 'test-live-parallel-revive' },
    repoPath: '/repo',
    orchestration: 'parallel',
    stageBases: { 0: 'base' },
    workers: ['executor', 'executor-2'],
    members: [
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', name: 'Exec' } },
      { "id": "executor-2", "name": "执行官 2", "role": "worker", "roleKind": "executor", body: {"kind":"base","name":"Exec2"} },
    ],
  })
  const store = fakeStore(room)
  store.writeAssignment({
    id: 'as-a', roomId: 'room-1', stageIndex: 0, toMemberId: 'executor', reason: 'dispatch',
    brief: {},  closedAt: 1, closeReason: 'failed', context: { parallel: true }, })
  store.writeAssignment({
    id: 'as-b', roomId: 'room-1', stageIndex: 0, toMemberId: 'executor-2', reason: 'dispatch',
    brief: {},  closedAt: 1, closeReason: 'cancelled', context: { parallel: true }, })
  const prompts = []
  const sendToMember = async (memberId, prompt, options = {}) => {
    prompts.push({ memberId, prompt, options })
    return { messageId: `m-${memberId}` }
  }
  const starter = createStageStarter({
    store,
    roomId: 'room-1',
    emit: () => {},
    handoff: createHandoff({ store, roomId: 'room-1', sendToMember, emit: () => {} }),
    sendToMember,
    integrate: async () => {},
    enqueue: task => task(),
  })
  await starter.startStage(room, 0, { only: ['executor'], rework: true })
  assert.deepEqual(prompts.map(item => item.memberId).sort(), ['executor', 'executor-2'])
})


test('a merge conflict goes back to the owning executor before it reaches the human', async () => {
  registerWorkspaceProvider('test-conflict-repair', {
    capabilities: () => ({ candidate: false, merge: true, isolation: 'worktree' }),
    integrate: () => ({ ok: false, files: ['shared.txt'], versions: [] }),
    head: () => 'base',
  })
  const room = makeRoom({
    repoPath: '/repo',
    primaryBranch: 'crew/abc/integration',
    branches: { executor: 'crew/abc/executor' },
    worktrees: { executor: '/repo-executor' },
    workspace: { provider: 'test-conflict-repair' },
  })
  const store = fakeStore(room)
  const repairs = []
  const integrator = createStageIntegrator({
    store,
    roomId: 'room-1',
    emit: () => {},
    markProgress: () => {},
    requestReview: async () => {},
    repair: async args => { repairs.push(args) },
  })
  const run = () => integrator.integrate({ stageIndex: 0, workers: ['executor'], base: 'base', turnId: 't1' })

  await run()
  assert.equal(repairs.length, 1, '第一次冲突派给执行官，不交给人')
  assert.deepEqual(repairs[0].conflict.files, ['shared.txt'])
  assert.equal(room.mergeConflict, undefined, '修复期间不挂“等人”的冲突')
  assert.equal(room.stageRepairs[0].attempts, 1)
  assert.match(store.messages.at(-1).text, /正在让/)

  await run()
  assert.equal(repairs.length, 2)
  assert.equal(room.stageRepairs[0].attempts, 2)

  await run()
  assert.equal(repairs.length, 2, '次数用完不再派')
  assert.equal(room.mergeConflict.stage, 0)
  assert.equal(room.mergeConflict.attempts, 2)
  assert.match(store.messages.at(-1).text, /自动解决没有成功/)
  assert.match(store.messages.at(-1).text, /再试一次/)
})

test('parallel workers carry their submitted proof into the merged result', async () => {
  registerWorkspaceProvider('test-proof-submissions', {
    capabilities: () => ({ merge: true, candidate: false, vcs: 'git' }),
    integrate: () => ({ ok: true }),
    head: () => 'integration-head',
    rangeChanges: async () => ({ files: [], diff: '' }),
    isolatedCopy: () => ({ path: '/tmp' }),
    removeIsolatedCopy: () => {},
  })
  const room = makeRoom({
    orchestration: 'parallel',
    verifiers: ['verifier'],
    workspace: { provider: 'test-proof-submissions' },
    repoPath: '/integration',
    stages: [{
      title: 'impl',
      kind: 'deliverable',
      state: 'active',
      deliverable: 'ship it',
      packages: [{ files: ['a.txt'], clauseIds: ['c1'] }, { files: ['b.txt'], clauseIds: ['c2'] }],
    }],
    workers: ['executor', 'executor-2'],
    branches: { executor: 'crew/abc/executor', 'executor-2': 'crew/abc/executor-2' },
    worktrees: { executor: '/worker-a', 'executor-2': '/worker-b' },
  })
  const store = fakeStore(room)
  for (const [worker, outcome] of [['executor', 'c1'], ['executor-2', 'c2']]) {
    store.appendMessage('room-1', {
      kind: 'evidence',
      authorId: worker,
      meta: {
        stage: 0,
        kind: 'result',
        proofSubmission: { kind: 'command', entry: 'true', steps: [{ run: 'true', outcomes: [outcome] }] },
      },
    })
  }
  const integrator = createStageIntegrator({
    store,
    roomId: 'room-1',
    emit: () => {},
    markProgress: () => {},
    requestReview: async () => {},
  })
  await integrator.integrate({ stageIndex: 0, workers: ['executor', 'executor-2'], base: 'base', turnId: 't-proof' })
  const result = store.messages.filter(message => message.kind === 'evidence' && message.meta?.kind === 'result').at(-1)
  assert.ok(result)
  assert.equal(result.meta.proof.status, 'verified')
  assert.equal(result.meta.proofSubmissions.length, 2)
  // 合并结果里的证明带着 outcomeChecks；复核和未覆盖对账从同一份 proof 派生，不再另存 checks。
  assert.deepEqual(result.meta.proof.outcomeChecks.map(check => check.outcomeId), ['c1', 'c2'])
})
