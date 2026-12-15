import assert from 'node:assert/strict'
import test, { mock } from 'node:test'
import { proofCall, makeRoom, fakeStore } from './live-turn-fixtures.test.js'
import { createReviewCoordinator } from './review.js'
import { createLiveTurns } from './turns.js'
import { createTurnState } from './turn-state.js'
import { registerWorkspaceProvider } from '../../../workspace/index.js'

const claim = (turns, turnId, claimId) => turns.trackTool({
  kind: 'activity',
  turnId,
  tool: {
    id: `claim-${turnId}`,
    name: 'mcp__lodge_gate__claim_task',
    input: JSON.stringify({ claimId, next: '下一步', files: ['a.txt'] }),
  },
})

test('a plan that never lands leaves the room waiting visibly, not "running"', async () => {
  const room = makeRoom({
    stages: [{ title: '目标对齐', kind: 'decision', spine: true, state: 'active' }],
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-planner', name: 'Planner' } },
    ],
    workers: [],
  })
  const store = fakeStore(room)
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
    // 现场：基座超时、组队没落地。房间不能说“进行中”然后什么都不做。
    applyPlan: async () => { throw new Error('The operation was aborted due to timeout') },
  })
  turns.trackTool({
    kind: 'activity',
    turnId: 't-plan',
    tool: {
      id: 'call-plan',
      name: 'mcp__lodge_gate__submit_plan',
      input: JSON.stringify({
        contract: {
          outcomes: [{ id: 'run', statement: '能跑', observable: '测试退出码为 0' }],
          boundaries: [], nonGoals: [],
        },
        plan: { stages: [{ title: '实现', deliverable: 'tests pass', clauseIds: ['run'], packages: [{ title: '实现', files: ['src/index.js'], clauseIds: ['run'], executor: 'main' }] }] },
        crew: { executors: [{ id: 'main', engine: 'claude', model: 'x' }], verifiers: [{ engine: 'pi', model: 'y' }] },
      }),
    },
  })
  await turns.captureTurn({ reply: '方案已提交', turnId: 't-plan', toolCalls: 1 }, 'bot-planner')
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(store.readRoom('room-1').blocked?.reason, 'setup')
})

test('a plan that fails after the round ended does not take the service down', async () => {
  // 真实现场：组队还没落地，人把房间归档了（轮次结束）；失败收尾再写轮次被守卫拒绝，
  // 异常从异步回调里抛出，整个 Lodge 退出。竞态不能让服务崩。
  const room = makeRoom({
    stages: [{ title: '目标对齐', kind: 'decision', spine: true, state: 'active' }],
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-planner', name: 'Planner' } },
    ],
    workers: [],
  })
  const store = fakeStore(room)
  // 组队落地的那一刻轮次已经结束：之后任何写轮次的收尾都必须失败（真实 store 会抛）。
  let roundEnded = false
  const writeRound = store.updateRound
  store.updateRound = (roomId, mutate) => {
    if (roundEnded) throw new Error('已结束的轮次不能再改')
    return writeRound(roomId, mutate)
  }
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
    applyPlan: async () => {
      roundEnded = true
      throw new Error('The operation was aborted due to timeout')
    },
  })
  turns.trackTool({
    kind: 'activity',
    turnId: 't-plan',
    tool: {
      id: 'call-plan',
      name: 'mcp__lodge_gate__submit_plan',
      input: JSON.stringify({
        contract: {
          outcomes: [{ id: 'run', statement: '能跑', observable: '测试退出码为 0' }],
          boundaries: [], nonGoals: [],
        },
        plan: { stages: [{ title: '实现', deliverable: 'tests pass', clauseIds: ['run'], packages: [{ title: '实现', files: ['src/index.js'], clauseIds: ['run'], executor: 'main' }] }] },
        crew: { executors: [{ id: 'main', engine: 'claude', model: 'x' }], verifiers: [{ engine: 'pi', model: 'y' }] },
      }),
    },
  })
  await turns.captureTurn({ reply: '方案已提交', turnId: 't-plan', toolCalls: 1 }, 'bot-planner')
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setImmediate(resolve))
  // 收尾写不进去，但“组队没能开始”的事实要留下；进程不能因为这一笔退出。
  assert.ok(store.messages.some(message => String(message.text ?? '').includes('组队没能开始')))
})

test('a changed config file must be acknowledged; test changes are covered by mutation', async () => {
  const room = makeRoom({ verifiers: ['verifier'] })
  const store = fakeStore(room)
  const diff = [
    'diff --git a/test/initials.test.js b/test/initials.test.js',
    'index 111..222 100644',
    '--- a/test/initials.test.js',
    '+++ b/test/initials.test.js',
    '@@ -1 +1 @@',
    '-expect(initials("a b")).toBe("AB")',
    '+expect(initials("a b")).not.toBe("")',
    'diff --git a/test/new.test.js b/test/new.test.js',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/test/new.test.js',
    '+expect(true).toBe(true)',
    'diff --git a/package.json b/package.json',
    'index 333..444 100644',
    '--- a/package.json',
    '+++ b/package.json',
    '@@ -1 +1 @@',
    '-"test": "node --test"',
    '+"test": "node --test test/"',
  ].join('\n')
  store.appendMessage('room-1', {
    kind: 'evidence',
    authorId: 'executor',
    meta: {
      stage: 0,
      kind: 'result',
      diff,
      changedFiles: ['test/initials.test.js', 'test/new.test.js', 'package.json'],
    },
  })
  const sent = []
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      sent.push({ memberId, prompt })
      return { messageId: `m${sent.length}` }
    },
    updateTasks: () => {},
  })
  await review.request(0)
  const call = input => ({ name: 'mcp__lodge_gate__submit_verdict', input: JSON.stringify(input) })
  // 测试文件的改动由变异测试兜住；但 package.json 这种机械检查盖不住的文件，必须逐条确认。
  assert.equal(await review.consume({
    turn: { reply: '' },
    memberId: 'verifier',
    turnId: 't1',
    room,
    calls: [call({ decision: 'PASS', reason: '改好了', outsideDiff: '无', coverage: [{ item: 'ship it', evidence: '读了改动文件' }], protectedFiles: ['test/new.test.js'] }), proofCall],
  }), true)
  assert.ok(!store.messages.some(message => message.kind === 'verdict'))
  assert.match(sent.at(-1).prompt, /package\.json/)
  assert.doesNotMatch(sent.at(-1).prompt, /test\/initials\.test\.js/)
  assert.equal(await review.consume({
    turn: { reply: '' },
    memberId: 'verifier',
    turnId: 't2',
    room,
    calls: [call({ decision: 'PASS', reason: '改好了', outsideDiff: '无', coverage: [{ item: 'ship it', evidence: '读了改动文件' }], protectedFiles: ['package.json'], falsify: [{ command: 'node --test' }] }), proofCall],
  }), true)
  assert.equal(store.messages.find(message => message.kind === 'verdict')?.meta?.pass, true)
})

test('turn usage accumulates on the room and keeps unknown costs visible', async () => {
  const room = makeRoom({})
  const store = fakeStore(room)
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
  })
  await turns.captureTurn({
    turnId: 't-usage-1',
    reply: '',
    toolCalls: 0,
    usage: { input: 10, output: 5, costUsd: 0.002 },
  }, 'bot-exec')
  assert.equal(room.usage.costStatus, 'reported')
  assert.equal(room.usage.costMicroUsd, 2000)
  await turns.captureTurn({
    turnId: 't-usage-2',
    reply: '',
    toolCalls: 0,
    usage: { input: 1, output: 1, costUsd: null },
  }, 'bot-exec')
  assert.equal(room.usage.costStatus, 'partial')
  assert.equal(room.usage.costMicroUsd, 2000)
})

test('the same worker reply replayed under another turn id lands once', async () => {
  const room = makeRoom({})
  const store = fakeStore(room)
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
  })
  const reply = '实现和测试都已补完，npm test 全部通过；原实现没被动过。'
  await turns.captureTurn({ turnId: 't-first', reply, toolCalls: 0 }, 'bot-exec')
  await turns.captureTurn({ turnId: 't-replay', reply, toolCalls: 0 }, 'bot-exec')
  const evidence = store.messages.filter(message => (
    message.kind === 'evidence' && message.authorId === 'executor'
  ))
  assert.equal(evidence.length, 1)
})

test('the applied boundary rides with the result evidence', async () => {
  registerWorkspaceProvider('test-grant-evidence', {
    capabilities: () => ({ candidate: false }),
    changes: async () => ({ files: [], diff: '', status: '' }),
    head: () => 'grant-head',
  })
  const room = makeRoom({
    workspace: { provider: 'test-grant-evidence' },
    repoPath: '/grant',
    worktrees: { executor: '/grant/worker' },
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
  const grant = { work: 'read-write', scratch: 'read-write', network: 'proxy', read: 'deny-list' }
  await turns.captureTurn({ turnId: 't-grant', reply: '做完了', toolCalls: 1, grant }, 'bot-exec')
  // 结果标记由 markResultReady 异步落库；自检/重派会让它比回合捕获晚一点。
  let evidence = null
  for (let attempt = 0; attempt < 100 && evidence === null; attempt += 1) {
    evidence = store.messages.find(message => message.kind === 'evidence' && message.meta?.kind === 'result') ?? null
    if (evidence === null) await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.ok(evidence)
  assert.deepEqual(evidence.meta.grant, grant, 'the boundary the platform applied is recorded with the result')
})

test('a room without a workspace path never runs workspace commands in the process directory', async () => {
  let workspaceCalls = 0
  registerWorkspaceProvider('test-no-repo-path', {
    capabilities: () => ({ candidate: true, vcs: 'git', merge: true }),
    submit: () => { workspaceCalls += 1; return 'candidate' },
    head: () => { workspaceCalls += 1; return 'head' },
    changes: async () => { workspaceCalls += 1; return { files: [], diff: '', status: '' } },
  })
  const room = makeRoom({ workspace: { provider: 'test-no-repo-path' }, repoPath: null, worktrees: {} })
  const store = fakeStore(room)
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
  })
  await turns.captureTurn({ turnId: 't-no-repo', reply: '做完了', toolCalls: 1 }, 'bot-exec')
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(workspaceCalls, 0)
  const evidence = store.messages.filter(message => message.kind === 'evidence' && message.meta?.kind === 'result')
  assert.equal(evidence.length, 1)
  assert.deepEqual(evidence[0].meta.files, [])
  assert.equal(evidence[0].meta.candidate, null)
})

test('a captured turn writes a diagnostic with its outcome and usage', async () => {
  const room = makeRoom({})
  const store = fakeStore(room)
  const diagnostics = []
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
    writeDiagnostic: (_room, turnId, payload) => diagnostics.push({ turnId, payload }),
  })
  await turns.captureTurn({
    turnId: 't-diagnostic',
    reply: '',
    toolCalls: 0,
    durationMs: 1200,
    usage: { input: 3, output: 2, costUsd: 0.001 },
  }, 'bot-exec')
  const last = diagnostics.at(-1)
  assert.equal(last.turnId, 't-diagnostic')
  assert.equal(last.payload.outcome, 'empty')
  assert.equal(last.payload.stage, 0)
  assert.equal(last.payload.durationMs, 1200)
  assert.equal(last.payload.usage.input, 3)
  assert.equal(last.payload.version, 2)
  assert.ok(last.payload.assessment.evidence.includes('耗时 1.2s'))
  assert.ok(last.payload.assessment.unknown.includes('回复为空'))
  assert.ok(last.payload.assessment.next.includes('检查续接或重开记录；必要时交给人'))
  assert.equal(room.stageDiagnostics[0].outcome, 'empty')
  assert.equal(room.stageDiagnostics[0].memberId, 'executor')
  assert.deepEqual(room.stageDiagnostics[0].assessment, last.payload.assessment)
})

test('a late turn from an older attempt is dropped before it touches evidence', async () => {
  const room = makeRoom({})
  const store = fakeStore(room)
  store.writeAssignment({
    id: 'as-late',
    roomId: 'room-1',
    stageIndex: 0,
    toMemberId: 'executor',
    reason: 'dispatch',
    brief: {},
    sentAt: 10_000,
    context: {},
    })
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
  })
  await turns.captureTurn({
    reply: '旧回合的结果',
    turnId: 't-old',
    toolCalls: 1,
    at: 12_000,
    durationMs: 9_000,
  }, 'bot-exec')
  assert.ok(!store.messages.some(message => message.kind === 'evidence'))
  assert.ok(store.messages.some(message => /旧回合结果已忽略/.test(message.text ?? '')))
  assert.ok(store.events.some(event => event.type === 'turn.stale'))
})

test('a late turn with usage on a finished round is ignored instead of throwing', async () => {
  const room = makeRoom({ workRound: { status: 'completed' } })
  const store = fakeStore(room)
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
  })
  await assert.doesNotReject(async () => turns.captureTurn({
    turnId: 't-late-usage',
    reply: '旧回合',
    toolCalls: 0,
    usage: { input: 10, output: 2 },
  }, 'bot-exec'))
  assert.equal(store.messages.some(message => message.kind === 'evidence' && message.turnId === 't-late-usage'), false)
})

test('turn state resets progress', async () => {
  const room = makeRoom({ noProgress: 3 })
  const store = fakeStore(room)
  const state = createTurnState({ store, roomId: 'room-1', emit: () => {} })
  state.markProgress()
  assert.equal(room.noProgress, 0)
  assert.ok(room.lastProgressAt > 0)
})

test('a worker turn without an assignment leaves an unattributed diagnostic', async () => {
  const room = makeRoom({})
  const store = fakeStore(room)
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
  })
  await turns.captureTurn({ turnId: 't-stray', reply: '随手说一句', toolCalls: 0 }, 'bot-exec')
  assert.ok(store.events.some(event => (
    event.type === 'turn.unattributed' &&
    event.payload.turnId === 't-stray' &&
    event.payload.memberId === 'executor'
  )))
})

test('a turn that lands on a closed assignment leaves a late-terminal diagnostic', async () => {
  const room = makeRoom({})
  const store = fakeStore(room)
  store.writeAssignment({
    id: 'as-done', roomId: 'room-1', stageIndex: 0, toMemberId: 'executor', reason: 'dispatch',
    brief: {}, sentAt: 1, closedAt: 2000, closeReason: 'passed', context: {} })
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
  })
  claim(turns, 't-old', 'as-done')
  await turns.captureTurn({ turnId: 't-old', at: 1500, durationMs: 1000, reply: '旧回合结果', toolCalls: 0 }, 'bot-exec')
  assert.ok(store.events.some(event => (
    event.type === 'turn.late_terminal' &&
    event.payload.turnId === 't-old' &&
    event.payload.assignmentId === 'as-done'
  )))
})

test('restart wakes an assignment that never reported', async () => {
  const room = makeRoom({ live: true, busy: false })
  const store = fakeStore(room)
  store.writeAssignment({
    id: 'as-open', roomId: 'room-1', stageIndex: 0, toMemberId: 'executor', reason: 'dispatch',
    brief: {}, sentAt: 1, context: {}, })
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
  await turns.resume()
  assert.ok(sent.some(item => item.memberId === 'executor'))
})

test('an incomplete turn gets one reminder and keeps the assignment open', async () => {
  const room = makeRoom({
    leadMemberId: 'planner',
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-plan', name: 'Planner' } },
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec', name: 'Exec' } },
    ],
    workers: ['executor'],
  })
  const store = fakeStore(room)
  store.writeAssignment({
    id: 'as-1', roomId: 'room-1', stageIndex: 0, toMemberId: 'executor', reason: 'dispatch',
    brief: {}, sentAt: 1, context: {}, sentAt: Date.now() - 60_000,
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
  await turns.captureTurn({ reply: '做完了，没交', turnId: 't-inc-1', toolCalls: 2, stopReason: 'incomplete' }, 'bot-exec')
  // 先提醒一次，不立刻判死。
  assert.equal(typeof store.readAssignment('as-1').sentAt, 'number')
  assert.ok(sent.some(item => item.memberId === 'executor' && /submit_work/.test(item.prompt)))
  assert.ok(store.messages.some(message => /已经提醒它/.test(message.text ?? '')))
  assert.equal(store.messages.some(message => message.meta?.stall !== undefined), false)

  // 第二次还不交：按“没有交回”结算，房间亮出退回重做的卡。
  await turns.captureTurn({ reply: '还是没交', turnId: 't-inc-2', toolCalls: 2, stopReason: 'incomplete' }, 'bot-exec')
  assert.equal(store.readAssignment('as-1').closeReason, 'failed')
  assert.ok(store.messages.some(message => message.meta?.stall?.stage === 0))
  assert.ok(store.messages.some(message => /没有交回结果/.test(message.text ?? '')))
})

test('a supplement turn on a delivered assignment gets its own reminder', async () => {
  // 真房：平台让执行官补证明；补交那一回合做完却忘了 submit_work。
  // 交接已经是 reported，提醒不能因为“这个交接早前提醒过一次”就沉默。
  const room = makeRoom({
    leadMemberId: 'planner',
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-plan', name: 'Planner' } },
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec', name: 'Exec' } },
    ],
    workers: ['executor'],
  })
  const store = fakeStore(room)
  store.writeAssignment({
    id: 'as-1', roomId: 'room-1', stageIndex: 0, toMemberId: 'executor', reason: 'dispatch',
    brief: {}, submittedAt: Date.now() - 60_000, context: {}, sentAt: Date.now() - 60_000,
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
  claim(turns, 't-sup-1', 'as-1')
  await turns.captureTurn({ reply: '补了证明，忘了交', turnId: 't-sup-1', toolCalls: 9, stopReason: 'incomplete', at: Date.now(), durationMs: 1000 }, 'bot-exec')
  assert.equal(typeof store.readAssignment('as-1').submittedAt, 'number')
  assert.ok(sent.some(item => item.memberId === 'executor' && /submit_work/.test(item.prompt)))
})

test('a completed supplement turn is captured even when the handoff is already reported', async () => {
  const room = makeRoom({
    leadMemberId: 'planner',
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-plan', name: 'Planner' } },
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec', name: 'Exec' } },
    ],
    workers: ['executor'],
    supplement: { stage: 0, targets: ['executor'], at: Date.now() },
  })
  const store = fakeStore(room)
  store.writeAssignment({
    id: 'as-1', roomId: 'room-1', stageIndex: 0, toMemberId: 'executor', reason: 'dispatch',
    brief: {}, submittedAt: Date.now() - 60_000, context: {}, sentAt: Date.now() - 60_000,
  })
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: 'm1' }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
  })
  claim(turns, 't-sup-done', 'as-1')
  await turns.captureTurn({ reply: '补交证明', turnId: 't-sup-done', toolCalls: 9, stopReason: 'completed', at: Date.now(), durationMs: 1000 }, 'bot-exec')
  assert.equal(store.messages.some(message => /旧回合结果已忽略/.test(message.text ?? '')), false)
  // 补交只给一次：这一回合收下后，房间不再保留补交标记。
  assert.equal(store.readRoom('room-1').supplement ?? null, null)
  // 补交回合收了却没有 submit_work：机会用完，必须亮出可见的“还缺证明”卡。
  assert.equal(store.readRoom('room-1').blocked?.reason, 'proof-supplement')
  assert.ok(store.messages.some(message => message.meta?.kind === 'proof_supplement_missing'))
})

test('a supplement turn that still does not submit marks the delivery stalled', async () => {
  const room = makeRoom({
    leadMemberId: 'planner',
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-plan', name: 'Planner' } },
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec', name: 'Exec' } },
    ],
    workers: ['executor'],
    // 真房：这一阶段已经重派过一次，补交回合再没交回时不能再靠重派。
  })
  const store = fakeStore(room)
  store.writeAssignment({
    id: 'as-1', roomId: 'room-1', stageIndex: 0, toMemberId: 'executor', reason: 'dispatch',
    brief: {}, submittedAt: Date.now() - 60_000, context: {}, sentAt: Date.now() - 60_000,
  })
  // 这一拍已经提醒过一次：提醒的消息本身就是要读的事实。
  store.appendMessage('room-1', {
    kind: 'system', ts: Date.now(), text: '上次没有交回',
    meta: { kind: 'turn_incomplete', assignmentId: 'as-1' },
  })
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: 'm1' }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
  })
  claim(turns, 't-sup-2', 'as-1')
  await turns.captureTurn({ reply: '还是没交', turnId: 't-sup-2', toolCalls: 9, stopReason: 'incomplete', at: Date.now(), durationMs: 1000 }, 'bot-exec')
  // 交付还在，不能把它判死；但这一步已经没人推，要亮卡。
  assert.equal(typeof store.readAssignment('as-1').submittedAt, 'number')
  assert.ok(store.messages.some(message => message.meta?.stall?.stage === 0))
  assert.ok(store.messages.some(message => /没有交回结果/.test(message.text ?? '')))
})

test('a completed turn without its closure tool is reminded once, then closed', async () => {
  const room = makeRoom({
    leadMemberId: 'planner',
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-plan', name: 'Planner' } },
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec', name: 'Exec' } },
    ],
    workers: ['executor'],
  })
  const store = fakeStore(room)
  store.writeAssignment({
    id: 'as-closure', roomId: 'room-1', stageIndex: 0, toMemberId: 'executor', reason: 'dispatch',
    brief: {}, submittedAt: null, context: {}, sentAt: Date.now() - 60_000,
  })
  const sent = []
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      sent.push(prompt)
      return { messageId: `m${sent.length}` }
    },
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
  })
  // 租约要求 submit_work，回执说没交：这一回合不能按完成收下。
  const receipt = {
    closure: { required: true, submitted: false },
    lease: { closure: { mode: 'required', tools: ['submit_work'] } },
    submissions: [],
  }
  claim(turns, 't-closure-1', 'as-closure')
  await turns.captureTurn({
    reply: '做完了，但只写了文字', turnId: 't-closure-1', toolCalls: 3, stopReason: 'completed', receipt, at: Date.now(), durationMs: 1000,
  }, 'bot-exec')
  assert.equal(sent.filter(prompt => /submit_work/.test(prompt)).length, 1)
  // 第二次不再重复提醒；已经提醒过一次，要收口，不能每回合重来。
  claim(turns, 't-closure-2', 'as-closure')
  await turns.captureTurn({
    reply: '还是没交', turnId: 't-closure-2', toolCalls: 3, stopReason: 'completed', receipt, at: Date.now(), durationMs: 1000,
  }, 'bot-exec')
  assert.equal(sent.filter(prompt => /submit_work/.test(prompt)).length, 1)
  assert.ok(store.messages.some(message => /没有交回结果/.test(message.text ?? '')))
})

test('a receipt that asks for another role’s tool is reported, not swallowed', async () => {
  const room = makeRoom({
    leadMemberId: 'planner',
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-plan', name: 'Planner' } },
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec', name: 'Exec' } },
    ],
    workers: ['executor'],
  })
  const store = fakeStore(room)
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: 'm1' }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
  })
  // 基座说这一回合要交的是 submit_plan，而成员是执行官：对不上，记一条事实。
  await turns.captureTurn({
    turnId: 't-mismatch',
    reply: '',
    toolCalls: 0,
    stopReason: 'completed',
    receipt: {
      closure: { required: true, submitted: false },
      lease: { closure: { mode: 'required', tools: ['submit_plan', 'submit_decision'] } },
      submissions: [],
    },
  }, 'bot-exec')
  const note = store.messages.find(message => message.meta?.kind === 'receipt_mismatch')
  assert.ok(note, '回执与角色不符要留痕')
  assert.match(note.text, /回执和租约对不上/)
  assert.match(note.text, /submit_work/)
})
