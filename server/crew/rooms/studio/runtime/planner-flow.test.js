import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rejectMeta, proofCall, makeRoom, fakeStore } from './live-turn-fixtures.test.js'
import { createHandoff } from '../delivery/handoff.js'
import { createStageIntegrator } from '../delivery/integration.js'
import { createReviewCoordinator } from './review.js'
import { createStageStarter } from './stage.js'
import { createLiveTurns } from './turns.js'
import { registerWorkspaceProvider } from '../../../workspace/index.js'
import { DEFAULT_HUMAN_NAME } from '../../../../../shared/human-profile.js'
import { closeDecisionHandoff } from './planner-turn.js'
import { createPlannerRouting } from './planner-routing.js'

test('a rejected stage routes the planner decision to the executor or the human', async () => {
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
  store.writeAssignment({
    id: 'as-old', roomId: 'room-1', stageIndex: 0, toMemberId: 'executor', reason: 'dispatch',
    roomType: 'studio',
    brief: {}, submittedAt: 1, context: {}, })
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
  await turns.captureTurn({ reply: '返工\n改成写入欢迎语', turnId: 't-lead-1', toolCalls: 0 }, 'bot-plan')
  const worker = sent.find(item => item.memberId === 'executor')
  assert.ok(worker)
  assert.match(worker.prompt, /改成写入欢迎语/)
  assert.match(worker.prompt, /lodge-internal/)
  assert.equal(room.lastPlannerDecision.kind, 'rework')
  assert.equal(room.lastPlannerDecision.judgment.decision, 'rework')
  assert.ok(store.messages.some(message => (
    message.kind === 'rework' &&
    message.meta?.stage === 0 &&
    message.meta?.source === 'planner'
  )))
  const reworkAssignment = store.readAssignments('room-1').find(item => item.reason === 'rework')
  assert.equal(reworkAssignment.parentAssignmentId, 'as-old')
  assert.equal(store.readAssignment('as-old').closeReason, 'failed')
  const reworkHandoff = store.events.find(event => (
    event.type === 'handoff.recorded' && event.payload.reason === 'rework'
  ))
  assert.ok(reworkHandoff)
  assert.equal(reworkHandoff.payload.from, 'planner')
  assert.deepEqual(reworkHandoff.payload.to, ['executor'])

  const humanRoom = makeRoom({
    leadMemberId: 'planner',
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-plan', name: 'Planner' } },
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec', name: 'Exec' } },
      { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', ref: 'bot-ver', name: 'Verifier' } },
    ],
  })
  const humanStore = fakeStore(humanRoom)
  humanStore.writeAssignment({
    id: 'as-human', roomId: 'room-1', stageIndex: 0, toMemberId: 'executor', reason: 'dispatch',
    roomType: 'studio',
    brief: {}, submittedAt: 1, context: {}, })
  humanStore.appendMessage('room-1', {
    kind: 'verdict', authorId: 'verifier', text: 'REJECT', meta: rejectMeta(0),
  })
  const humanSent = []
  const humanTurns = createLiveTurns({
    store: humanStore,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      humanSent.push({ memberId, prompt })
      return { messageId: `m${humanSent.length}` }
    },
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
  })
  await humanTurns.captureTurn({ reply: '交给人\n需要你决定权限', turnId: 't-lead-2', toolCalls: 0 }, 'bot-plan')
  assert.equal(humanSent.length, 0)
  assert.equal(humanRoom.lastPlannerDecision.kind, 'human')
  assert.equal(humanStore.readAssignment('as-human').closeReason, 'rejected')
  assert.equal(humanStore.messages.some(message => message.kind === 'system' && /规划师把/.test(message.text)), false)
})

test('a planner rework handoff is on record before the worker is woken', async () => {
  // 真房：投递到执行官一直失败，规划师的交接卡也跟着消失了，时间线上只剩规划师突然说话。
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
  store.writeAssignment({
    id: 'as-old', roomId: 'room-1', stageIndex: 0, toMemberId: 'executor', reason: 'dispatch',
    roomType: 'studio', brief: {}, submittedAt: 1, context: {},
  })
  store.appendMessage('room-1', {
    kind: 'verdict', authorId: 'verifier', text: 'REJECT', meta: rejectMeta(0),
  })
  let sawHandoff = false
  const route = createPlannerRouting({
    store,
    roomId: 'room-1',
    sendToMember: async () => ({ messageId: 'm' }),
    handoff: {
      trigger: async () => {
        sawHandoff = store.events.some(event => (
          event.type === 'handoff.recorded' && event.payload.reason === 'rework'
        ))
        throw new Error('busy')
      },
    },
    plannerNudges: new Set(),
  })
  assert.equal(route(room, 0, { reply: '返工\n改成写入欢迎语', turnId: 't-lead-busy' }, []), true)
  assert.equal(sawHandoff, true)
  const handoff = store.events.find(event => (
    event.type === 'handoff.recorded' && event.payload.reason === 'rework'
  ))
  assert.ok(handoff)
  assert.deepEqual(handoff.payload.to, ['executor'])
})

test('a rework the base is too busy for is queued, not counted as a failure', async () => {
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
  store.writeAssignment({
    id: 'as-old', roomId: 'room-1', stageIndex: 0, toMemberId: 'executor', reason: 'dispatch',
    roomType: 'studio', brief: {}, submittedAt: 1, context: {},
  })
  store.appendMessage('room-1', { kind: 'verdict', authorId: 'verifier', text: 'REJECT', meta: rejectMeta(0) })
  const queued = []
  const route = createPlannerRouting({
    store,
    roomId: 'room-1',
    sendToMember: async () => ({ messageId: 'm' }),
    handoff: {
      trigger: async () => {
        throw Object.assign(new Error('这一轮还在跑'), { status: 409 })
      },
    },
    plannerNudges: new Set(),
    queueWork: async payload => { queued.push(payload); return true },
  })
  route(room, 0, { reply: '返工\n改成写入欢迎语', turnId: 't-lead-busy-queue' }, [])
  // 投递失败的回调在微任务里跑，等一拍再断言。
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(queued.length, 1)
  assert.deepEqual(queued[0].only, ['executor'])
  assert.equal(queued[0].rework, true)
  assert.equal(store.messages.some(message => /重做没能交给/.test(message.text ?? '')), false)
})

test('a planner decision in a paused room is not routed', async () => {
  const room = makeRoom({
    state: 'paused',
    leadMemberId: 'planner',
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-plan', name: 'Planner' } },
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec', name: 'Exec' } },
      { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', ref: 'bot-ver', name: 'Verifier' } },
    ],
    workers: ['executor'],
  })
  const store = fakeStore(room)
  store.writeAssignment({
    id: 'as-old', roomId: 'room-1', stageIndex: 0, toMemberId: 'executor', reason: 'dispatch',
    roomType: 'studio', brief: {}, submittedAt: 1, context: {},
  })
  store.appendMessage('room-1', {
    kind: 'verdict', authorId: 'verifier', text: 'REJECT', meta: rejectMeta(0),
  })
  const sent = []
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async memberId => { sent.push(memberId); return { messageId: null } },
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
  })
  await turns.captureTurn({ reply: '返工\n改一下', turnId: 't-paused', toolCalls: 0 }, 'bot-plan')
  assert.deepEqual(sent, [])
  assert.equal(store.messages.some(message => /规划师的决定没有生效/.test(message.text ?? '')), true)
  assert.equal(room.lastPlannerDecision, undefined)
})

test('a planner gate call decides without parsing the reply', async () => {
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
  turns.trackTool({
    kind: 'activity',
    turnId: 't-lead-gate',
    tool: {
      id: 'call-gate',
      name: 'mcp__lodge_gate__submit_decision',
      input: JSON.stringify({ decision: 'human', reason: '权限要你定', actionRequired: '选一个权限' }),
    },
  })
  await turns.captureTurn({ reply: '已提交', turnId: 't-lead-gate', toolCalls: 1 }, 'bot-plan')
  assert.equal(room.lastPlannerDecision.kind, 'human')
  assert.equal(room.lastPlannerDecision.judgment.source, 'gate')
  assert.equal(room.lastPlannerDecision.judgment.actionRequired, '选一个权限')
  assert.equal(sent.length, 0)
})

test('a planner answer closes the decision handoff that carried it', async () => {
  // 真房：规划师改完契约，派给它的那份答复交接还挂在 sent——界面以为平台还在干活，
  // 这一步停住了 18 分钟也不亮卡。回合被用掉，交接就该结束。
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
  store.writeAssignment({
    id: 'as-decision', roomId: 'room-1', stageIndex: 0, fromMemberId: 'system', toMemberId: 'planner',
    reason: 'decision', roomType: 'studio', brief: {}, sentAt: 1, context: {}, })
  store.writeAssignment({
    id: 'as-dispatch', roomId: 'room-1', stageIndex: 0, fromMemberId: 'planner', toMemberId: 'executor',
    reason: 'dispatch', roomType: 'studio', brief: {}, sentAt: 1, context: {}, })
  closeDecisionHandoff({ store, roomId: 'room-1', stageIndex: 0, memberId: 'planner', turnId: 't-amend' })
  assert.equal(typeof store.readAssignment('as-decision').submittedAt, 'number')
  // 别人的交接不动。
  assert.equal(typeof store.readAssignment('as-dispatch').sentAt, 'number')
})



test('a lead plan call hands the proposal to the platform without an @', async () => {
  const room = makeRoom({
    stages: [{ title: '目标对齐', kind: 'decision', spine: true, state: 'active' }],
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-planner', name: 'Planner' } },
    ],
    workers: [],
    // 上一次没交出队伍留下的停住标记：补交上方案之后就该消失。
    blocked: { stage: 0, reason: 'plan', at: 1 },
  })
  const store = fakeStore(room)
  const sent = []
  const applied = []
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => { sent.push({ memberId, prompt }); return { messageId: null } },
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
    applyPlan: async (roomId, result) => { applied.push({ roomId, result }) },
  })
  turns.trackTool({
    kind: 'activity',
    turnId: 't-plan',
    tool: {
      id: 'call-plan',
      name: 'mcp__lodge_gate__submit_plan',
      input: JSON.stringify({
        contract: {
          outcomes: [{ id: 'run', statement: '能跑', observable: '测试退出码为 0', covers: ['ship it'], acceptance: { kind: 'evidence', example: { input: 'a b', expect: 'a-b' } } }],
          boundaries: ['不改接口'],
          nonGoals: ['不加新功能'],
        },
        plan: {
          stages: [{
            title: '实现',
            deliverable: 'tests pass',
            clauseIds: ['run'],
            packages: [{ title: '实现', files: ['src/index.js'], clauseIds: ['run'], executor: 'main' }],
          }],
        },
        crew: { executors: [{ id: 'main', engine: 'claude', model: 'x' }], verifiers: [{ engine: 'pi', model: 'y' }] },
      }),
    },
  })
  await turns.captureTurn({ reply: '方案和队伍已提交', turnId: 't-plan', toolCalls: 1 }, 'bot-planner')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(applied.length, 1)
  assert.equal(applied[0].roomId, 'room-1')
  assert.equal(applied[0].result.proposal.crew.executors[0].engine, 'claude')
  assert.equal('verifiers' in applied[0].result.proposal.crew, false)
  assert.equal(sent.length, 0)
  assert.equal(store.readRoom('room-1').blocked, null)
})

test('a bootstrap planner that forgets submit_plan is nudged once, then surfaced', async () => {
  const room = makeRoom({
    stages: [{ title: '目标对齐', kind: 'decision', spine: true, state: 'active' }],
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-planner', name: 'Planner' } },
    ],
    workers: [],
  })
  const store = fakeStore(room)
  const sent = []
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => { sent.push({ memberId, prompt }); return { messageId: null } },
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
  })
  await turns.captureTurn({ reply: '我先分析一下。', turnId: 't-no-plan-1', toolCalls: 0 }, 'bot-planner')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(sent.length, 1)
  assert.match(sent[0].prompt, /submit_plan/)
  assert.match(sent[0].prompt, /不要继续分析/)

  await turns.captureTurn({ reply: '还在分析。', turnId: 't-no-plan-2', toolCalls: 0 }, 'bot-planner')
  assert.match(String(store.messages.at(-1)?.text ?? ''), /还没有提交队伍/)
  // 说了停就要真的停：房间不能还挂在“进行中”，让界面和评测以为有人在做。
  assert.equal(store.readRoom('room-1').blocked?.reason, 'plan')
  assert.equal(store.readRoom('room-1').blocked?.stage, 0)
})

test('asking a decision pauses every member except the planner', async () => {
  const room = makeRoom({
    stages: [
      { title: '实现', kind: 'deliverable', state: 'active', deliverable: 'a result' },
      { title: '验收与结论', kind: 'decision', spine: true, state: 'pending' },
    ],
    leadMemberId: 'planner',
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-planner', name: 'Planner' } },
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec', name: 'Exec' } },
      { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', ref: 'bot-ver', name: 'Verifier' } },
    ],
    workers: ['executor'],
  })
  const store = fakeStore(room)
  const attended = []
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
    setMembers: async (_roomId, ids) => {
      attended.push(ids)
      return ids
    },
  })
  turns.trackTool({
    kind: 'activity',
    turnId: 't-ask',
    tool: {
      id: 'call-ask',
      name: 'mcp__lodge_gate__ask_decision',
      input: JSON.stringify({
        question: '走哪条路？',
        options: [
          { id: 'a', title: 'A', effect: '走 A 会得到什么' },
          { id: 'b', title: 'B', effect: '走 B 会得到什么' },
        ],
        recommended: 'a',
        reversible: true,
      }),
    },
  })
  await turns.captureTurn({ turnId: 't-ask', reply: '等你选', toolCalls: 1 }, 'bot-planner')
  assert.deepEqual(attended, [['planner']])
  assert.equal(store.current.pendingDecision.status, 'open')
})

test('a planner question pauses the room without a decision card', async () => {
  const room = makeRoom({
    stages: [
      { title: '实现', kind: 'deliverable', state: 'active', deliverable: 'a result' },
      { title: '验收与结论', kind: 'decision', spine: true, state: 'pending' },
    ],
    leadMemberId: 'planner',
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-planner', name: 'Planner' } },
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec', name: 'Exec' } },
      { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', ref: 'bot-ver', name: 'Verifier' } },
    ],
    workers: ['executor'],
    pendingDecision: null,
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
  turns.trackTool({
    kind: 'activity',
    turnId: 't-question',
    tool: {
      id: 'call-question',
      name: 'mcp__lodge_gate__ask_question',
      input: JSON.stringify({ question: '上次说的版式是哪一版？' }),
    },
  })
  await turns.captureTurn({ turnId: 't-question', reply: '问一句', toolCalls: 1 }, 'bot-planner')
  assert.equal(store.current.openQuestion, '上次说的版式是哪一版？')
  assert.equal(store.current.pendingDecision, null)
})

test('a planner stop request really stops the round', async () => {
  const room = makeRoom({
    stages: [
      { title: '实现', kind: 'deliverable', state: 'active', deliverable: 'a result' },
      { title: '验收与结论', kind: 'decision', spine: true, state: 'pending' },
    ],
    leadMemberId: 'planner',
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-planner', name: 'Planner' } },
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec', name: 'Exec' } },
      { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', ref: 'bot-ver', name: 'Verifier' } },
    ],
    workers: ['executor'],
    workRound: { id: 'round-1', status: 'active' },
    pendingDecision: null,
  })
  const store = fakeStore(room)
  const stopped = []
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
    stopRound: (roomId, request) => {
      stopped.push([roomId, request])
      return Promise.resolve({ ok: true })
    },
  })
  turns.trackTool({
    kind: 'activity',
    turnId: 't-stop',
    tool: {
      id: 'call-stop',
      name: 'mcp__lodge_gate__stop_round',
      input: JSON.stringify({ reason: '用户说停下' }),
    },
  })
  await turns.captureTurn({ turnId: 't-stop', reply: '已停。', toolCalls: 1 }, 'bot-planner')
  await turns.captureTurn({ turnId: 't-stop', reply: '已停。', toolCalls: 1 }, 'bot-planner')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(stopped, [['room-1', { reason: '用户说停下' }]])
})

test('a stop advice waits for an in-flight assignment instead of cutting it off', async () => {
  const room = makeRoom({
    stages: [
      { title: '实现', kind: 'deliverable', state: 'active', deliverable: 'a result' },
      { title: '验收与结论', kind: 'decision', spine: true, state: 'pending' },
    ],
    leadMemberId: 'planner',
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-planner', name: 'Planner' } },
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec', name: 'Exec' } },
    ],
    workers: ['executor'],
  })
  const store = fakeStore(room)
  store.writeAssignment({
    id: 'as-live', roomId: 'room-1', stageIndex: 0, toMemberId: 'executor', reason: 'dispatch',
    brief: {}, sentAt: 1, context: {}, })
  const stopped = []
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
    stopRound: (roomId, request) => {
      stopped.push([roomId, request])
      return Promise.resolve({ ok: true })
    },
  })
  const advice = turns.adviseStop({ reason: '不值得继续' })
  assert.equal(advice?.deferred, true)
  assert.deepEqual(stopped, [])
  assert.ok(store.messages.some(message => /规划师建议停下/.test(message.text ?? '')))
  // 在跑的那一位交回之后，系统才停。
  store.writeAssignment({
    id: 'as-live', roomId: 'room-1', stageIndex: 0, toMemberId: 'executor', reason: 'dispatch',
    roomType: 'studio',
    brief: {}, submittedAt: 1, context: {}, })
  await turns.maybeStop()
  assert.deepEqual(stopped, [['room-1', { reason: '不值得继续' }]])
})

test('a planner resume request reopens the stopped round', async () => {
  const room = makeRoom({
    stages: [
      { title: '实现', kind: 'deliverable', state: 'active', deliverable: 'a result' },
      { title: '验收与结论', kind: 'decision', spine: true, state: 'pending' },
    ],
    leadMemberId: 'planner',
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-planner', name: 'Planner' } },
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec', name: 'Exec' } },
      { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', ref: 'bot-ver', name: 'Verifier' } },
    ],
    workers: ['executor'],
    workRound: { id: 'round-1', status: 'stopped' },
    pendingDecision: null,
  })
  const store = fakeStore(room)
  const resumed = []
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
    resumeRound: roomId => {
      resumed.push(roomId)
      return { ok: true, body: { round: { id: 'round-1' } } }
    },
  })
  turns.trackTool({
    kind: 'activity',
    turnId: 't-resume',
    tool: { id: 'call-resume', name: 'mcp__lodge_gate__resume_round', input: '{}' },
  })
  await turns.captureTurn({ turnId: 't-resume', reply: '好，接着做。', toolCalls: 1 }, 'bot-planner')
  await turns.captureTurn({ turnId: 't-resume', reply: '好，接着做。', toolCalls: 1 }, 'bot-planner')
  assert.deepEqual(resumed, ['room-1'])
})

test('the planner cannot stop a stopped round or resume an active one', async () => {
  const members = [
    { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-planner', name: 'Planner' } },
    { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec', name: 'Exec' } },
  ]
  const stoppedRoom = makeRoom({
    workRound: { id: 'round-1', status: 'stopped' },
    leadMemberId: 'planner',
    members,
    workers: ['executor'],
  })
  const stoppedStore = fakeStore(stoppedRoom)
  const stopped = []
  const stopTurns = createLiveTurns({
    store: stoppedStore,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
    stopRound: (roomId, request) => {
      stopped.push([roomId, request])
      return Promise.resolve({ ok: true })
    },
  })
  stopTurns.trackTool({
    kind: 'activity',
    turnId: 't-stop-closed',
    tool: { id: 'call-stop-closed', name: 'mcp__lodge_gate__stop_round', input: JSON.stringify({ reason: '停下' }) },
  })
  await stopTurns.captureTurn({ turnId: 't-stop-closed', reply: '已停。', toolCalls: 1 }, 'bot-planner')
  // 停下的一轮不再收回合（roundOpen=false），所以 stop_round 不会被执行；
  // 这条用例只锁“不会真的停第二次”。
  assert.deepEqual(stopped, [])

  const activeRoom = makeRoom({
    workRound: { id: 'round-1', status: 'active' },
    leadMemberId: 'planner',
    members,
    workers: ['executor'],
  })
  const activeStore = fakeStore(activeRoom)
  const resumed = []
  const resumeTurns = createLiveTurns({
    store: activeStore,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
    resumeRound: roomId => {
      resumed.push(roomId)
      return { ok: true, body: { round: { id: 'round-1' } } }
    },
  })
  resumeTurns.trackTool({
    kind: 'activity',
    turnId: 't-resume-open',
    tool: { id: 'call-resume-open', name: 'mcp__lodge_gate__resume_round', input: '{}' },
  })
  await resumeTurns.captureTurn({ turnId: 't-resume-open', reply: '继续。', toolCalls: 1 }, 'bot-planner')
  assert.deepEqual(resumed, [])
  assert.ok(activeStore.messages.some(message => /这一轮现在不能继续/.test(message.text ?? '')))
})

test('reconnecting after the card is answered does not reopen the room chat', async () => {
  const room = makeRoom({
    pendingDecision: {
      id: 'd-old',
      status: 'answered',
      question: '走哪条路？',
      options: [{ id: 'a', title: 'A', effect: 'A' }, { id: 'b', title: 'B', effect: 'B' }],
      recommended: 'a',
    },
  })
  const store = fakeStore(room)
  const attended = []
  createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
    setMembers: async (_roomId, ids) => {
      attended.push(ids)
      return ids
    },
  })
  assert.deepEqual(attended, [])
})

test('reconnecting while the card is open leaves only the planner in the room chat', async () => {
  const room = makeRoom({
    leadMemberId: 'planner',
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-planner', name: 'Planner' } },
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec', name: 'Exec' } },
      { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', ref: 'bot-ver', name: 'Verifier' } },
    ],
    pendingDecision: {
      id: 'd-open',
      status: 'open',
      question: '走哪条路？',
      options: [{ id: 'a', title: 'A', effect: 'A' }, { id: 'b', title: 'B', effect: 'B' }],
      recommended: 'a',
    },
  })
  const store = fakeStore(room)
  const attended = []
  createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
    setMembers: async (_roomId, ids) => {
      attended.push(ids)
      return ids
    },
  })
  assert.deepEqual(attended, [['planner']])
})

test('a planner summary after a passed verdict closes the last step without another click', async () => {
  const room = makeRoom({
    leadMemberId: 'planner',
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-planner', name: 'Planner' } },
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec', name: 'Exec' } },
      { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', ref: 'bot-ver', name: 'Verifier' } },
    ],
    workers: ['executor'],
    stages: [
      { title: '写一句说明', kind: 'deliverable', state: 'active', deliverable: 'a result' },
      { title: '验收与结论', kind: 'decision', spine: true, state: 'pending' },
    ],
  })
  const store = fakeStore(room)
  store.messages.push({ id: 'v-pass', kind: 'verdict', meta: { pass: true, stage: 0 } })
  const closed = []
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
    confirmStage: async (_roomId, stage, options) => { closed.push([stage, options]); return { ok: true } },
  })
  await turns.captureTurn({ turnId: 't-summary', reply: '这一步做完了，验收也过了。', toolCalls: 0 }, 'bot-planner')
  assert.deepEqual(closed, [[0, { by: 'system' }]])
})

test('a planner turn without a submitted decision is nudged once, then handed to the human', async () => {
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
  await turns.captureTurn({ reply: '验收员判了没过，需要你拍板', turnId: 't-lead-1', toolCalls: 0 }, 'bot-plan')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].memberId, 'planner')
  assert.match(sent[0].prompt, /submit_decision/)
  assert.equal(room.lastPlannerDecision, undefined)

  await turns.captureTurn({ reply: '还是需要你拍板', turnId: 't-lead-2', toolCalls: 0 }, 'bot-plan')
  assert.equal(room.lastPlannerDecision.kind, 'human')
  assert.equal(room.lastPlannerDecision.judgment.source, 'missing')
  assert.match(room.lastPlannerDecision.judgment.actionRequired, /没有提交决定/)
  assert.ok(store.events.some(event => event.type === 'handoff.human'))
})

test('a planner nudge leaves no timer; the next captured turn closes it', () => {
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
  store.appendMessage('room-1', { kind: 'verdict', authorId: 'verifier', text: 'REJECT', meta: rejectMeta(0) })
  const sent = []
  const scheduled = []
  const plannerNudges = new Set()
  const route = createPlannerRouting({
    store,
    roomId: 'room-1',
    sendToMember: async (memberId, prompt) => {
      sent.push({ memberId, prompt })
      return { messageId: `m${sent.length}` }
    },
    handoff: { trigger: async () => {} },
    plannerNudges,
    // 旧接口的定时器参数：即使传进来也不该再用它收口。
    schedule: (...args) => scheduled.push(args),
    expireCards: () => {},
  })

  route(room, 0, { reply: '', turnId: 't-lead-1' }, [])
  assert.equal(sent.length, 1)
  assert.equal(plannerNudges.size, 1)
  assert.deepEqual(scheduled, [])
  assert.equal(room.lastPlannerDecision, undefined)

  route(room, 0, { reply: '还是需要你拍板', turnId: 't-lead-2' }, [])
  assert.equal(room.lastPlannerDecision.kind, 'human')
  assert.equal(room.lastPlannerDecision.judgment.source, 'missing')
})

test('a review request always gets one system handoff, even if the executor wrote @', async () => {
  const room = makeRoom({ verifiers: ['verifier'] })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', resultText: '', diff: '' },
  })
  // 执行官最后一句已经按规矩 @ 了验收员。
  store.appendMessage('room-1', {
    kind: 'chat',
    authorId: 'executor',
    text: '改完了，@验收员 麻烦看一下这版。',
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
  assert.deepEqual(sent.map(item => item.memberId), ['verifier'])
  assert.equal(store.events.filter(event => (
    event.type === 'handoff.recorded' && event.payload.reason === 'review'
  )).length, 1)
})

test('a solo planner turn does not close the alignment before the crew exists', async () => {
  const room = makeRoom({
    stages: [
      { title: '目标对齐', kind: 'decision', spine: true, state: 'active' },
      { title: 'impl', kind: 'deliverable', state: 'pending' },
    ],
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-planner', name: 'Planner' } },
    ],
    workers: [],
  })
  const store = fakeStore(room)
  const confirmed = []
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => ({ messageId: null }),
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
    confirmStage: (roomId, index) => { confirmed.push([roomId, index]) },
  })
  await turns.captureTurn({
    turnId: 't-align',
    reply: '目标清楚，对齐通过，没有待确认项。',
    toolCalls: 0,
  }, 'bot-planner')
  // 启动态没有执行官：对齐等规划师的 submit_plan，不靠一句话自动通过。
  assert.deepEqual(confirmed, [])
})

test('a parallel rework decided by the planner goes into the member private worktree', async () => {
  registerWorkspaceProvider('test-live-planner-rework-parallel', {
    capabilities: () => ({ candidate: false, merge: true, isolation: 'worktree' }),
    head: () => 'base',
  })
  const room = makeRoom({
    workspace: { provider: 'test-live-planner-rework-parallel' },
    orchestration: 'parallel',
    leadMemberId: 'planner',
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-plan', name: 'Planner' } },
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec', name: 'Exec' } },
      { "id": "executor-2", "name": "执行官二号", "role": "worker", "roleKind": "executor", body: {"kind":"base","ref":"bot-exec2","name":"Exec2"} },
      { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', ref: 'bot-ver', name: 'Verifier' } },
    ],
    workers: ['executor', 'executor-2'],
    stages: [{
      title: 'impl',
      kind: 'deliverable',
      state: 'active',
      deliverable: 'ship it',
      assignees: ['executor', 'executor-2'],
    }],
  })
  const store = fakeStore(room)
  for (const id of ['executor', 'executor-2']) {
    store.writeAssignment({
      id: `as-${id}`, roomId: 'room-1', stageIndex: 0, toMemberId: id, reason: 'dispatch',
      brief: {}, context: { parallel: true }, })
  }
  store.appendMessage('room-1', {
    kind: 'verdict', authorId: 'verifier', text: 'REJECT', meta: rejectMeta(0),
  })
  const sent = []
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt, options = {}) => {
      sent.push({ memberId, prompt, options })
      return { messageId: `m${sent.length}` }
    },
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
  })
  await turns.captureTurn({ reply: '返工\n两人各写自己的文件', turnId: 't-lead-parallel', toolCalls: 0 }, 'bot-plan')
  assert.equal(sent.length, 2)
  assert.deepEqual(sent.map(item => item.memberId).sort(), ['executor', 'executor-2'])
  assert.ok(sent.every(item => item.options.privateRoom === true))
})

test('an empty parallel turn closes its assignment and keeps the other worker waiting', async () => {
  const room = makeRoom({
    leadMemberId: 'planner',
    members: [
      { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-plan', name: 'Planner' } },
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec', name: 'Exec' } },
      { id: 'executor-2', name: '执行官二号', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec2', name: 'Exec2' } },
    ],
    workers: ['executor', 'executor-2'],
    stages: [{
      title: 'impl',
      kind: 'deliverable',
      state: 'active',
      deliverable: 'ship it',
      assignees: ['executor', 'executor-2'],
    }],
  })
  const store = fakeStore(room)
  for (const id of ['executor', 'executor-2']) {
    store.writeAssignment({
      id: `as-${id}`, roomId: 'room-1', stageIndex: 0, toMemberId: id, reason: 'dispatch',
      brief: {}, context: { parallel: true },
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
  turns.trackTool({
    kind: 'activity',
    turnId: 't-empty',
    tool: {
      id: 'claim-t-empty',
      name: 'mcp__lodge_gate__claim_task',
      input: JSON.stringify({ claimId: 'as-executor', next: '下一步', files: ['a.txt'] }),
    },
  })
  await turns.captureTurn({ reply: '', toolCalls: 0, turnId: 't-empty' }, 'bot-exec')
  assert.ok(store.messages.some(message => /没有产出；继续等其它成员/.test(message.text ?? '')))
  assert.equal(store.readAssignments('room-1').find(item => item.id === 'as-executor').closeReason, 'failed')
})

test('a single worker stage sends the prompt and posts the handoff projection', async () => {
  registerWorkspaceProvider('test-live-stage', {
    capabilities: () => ({ candidate: false, isolation: 'worktree' }),
    head: () => '',
  })
  const room = makeRoom({
    workspace: { provider: 'test-live-stage' },
    stages: [{
      title: 'impl',
      kind: 'deliverable',
      state: 'active',
      deliverable: 'ship it',
      clauseIds: ['run'],
      packages: [{ title: '实现', files: ['src/a.js'], clauseIds: ['run'] }],
    }],
    members: [
      { id: 'lead', name: '规划师', role: 'lead', roleKind: 'planner', body: { kind: 'base', ref: 'bot-lead', name: '规划师' } },
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', ref: 'bot-exec', name: '执行官' } },
      { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier', body: { kind: 'base', ref: 'bot-ver', name: '验收员' } },
    ],
  })
  const store = fakeStore(room)
  const prompts = []
  const starter = createStageStarter({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      prompts.push({ memberId, prompt })
      return { messageId: 'm1' }
    },
    handoff: createHandoff({ store, roomId: 'room-1', sendToMember: async (memberId, prompt) => {
      prompts.push({ memberId, prompt })
      return { messageId: 'm1' }
    }, emit: () => {} }),
    updateTasks: () => {},
    integrate: async () => {},
    enqueue: task => task(),
  })
  await starter.startStage(room, 0)
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].memberId, room.workers[0])
  assert.match(prompts[0].prompt, /这一步要交付：ship it/)
  assert.match(prompts[0].prompt, /当前步骤：第 1 步「impl」/)
  assert.match(prompts[0].prompt, /\[run\]/)
  const handoff = store.events.find(event => event.type === 'handoff.recorded')
  assert.match(handoff.payload.text, /@执行官 第 1 步「impl」交给你/)
  const assignment = store.readAssignments('room-1')[0]
  assert.equal(typeof assignment.sentAt, 'number')
  assert.deepEqual(assignment.context.clauseIds, ['run'])
})

test('a parallel stage delivers into each worktree without waking the planner', async () => {
  registerWorkspaceProvider('test-live-parallel-spoken', {
    capabilities: () => ({ candidate: false, merge: true, isolation: 'worktree' }),
    head: () => 'base',
  })
  const room = makeRoom({
    workspace: { provider: 'test-live-parallel-spoken' },
    repoPath: '/repo',
    orchestration: 'parallel',
    workers: ['executor', 'executor-2'],
    members: [
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', name: 'Exec' } },
      { "id": "executor-2", "name": "执行官 2", "role": "worker", "roleKind": "executor", body: {"kind":"base","name":"Exec2"} },
    ],
  })
  const store = fakeStore(room)
  const prompts = []
  const sendToMember = async (memberId, prompt, options = {}) => {
    prompts.push({ memberId, prompt, options })
    return { messageId: `m-${memberId}` }
  }
  const plannerPrompts = []
  const handoff = createHandoff({ store, roomId: 'room-1', sendToMember, emit: () => {} })
  const starter = createStageStarter({
    store,
    roomId: 'room-1',
    emit: () => {},
    handoff,
    sendToMember,
    askPlanner: async prompt => {
      plannerPrompts.push(prompt)
      return '执行官写一个文件，执行官 2 写另一个文件。'
    },
    integrate: async () => {},
    enqueue: task => task(),
  })
  await starter.startStage(room, 0)
  assert.equal(plannerPrompts.length, 0)
  assert.deepEqual(prompts.map(item => item.memberId), ['executor', 'executor-2'])
  assert.match(prompts[0].prompt, /自己的 worktree/)
  assert.match(prompts[1].prompt, /自己的 worktree/)
  assert.equal(prompts[0].options.privateRoom, true)
  assert.equal(prompts[1].options.privateRoom, true)
})

test('a rework note reaches the worker even when the planner speaks without @', async () => {
  registerWorkspaceProvider('test-live-rework-note', {
    capabilities: () => ({ candidate: false, merge: true, isolation: 'worktree' }),
    head: () => 'base',
  })
  const room = makeRoom({
    workspace: { provider: 'test-live-rework-note' },
    repoPath: '/repo',
    stageBases: { 0: 'base' },
    workers: ['executor'],
    members: [
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', name: 'Exec' } },
    ],
  })
  const store = fakeStore(room)
  const prompts = []
  const plannerPrompts = []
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
    askPlanner: async prompt => {
      plannerPrompts.push(prompt)
      // 规划师先开口之前，这一棒已经落成一张交接卡。
      assert.ok(store.events.some(event => (
        event.type === 'handoff.recorded' && event.payload.reason === 'rework'
      )))
      // 旁白不能挡在执行官开工前面：基座同一群聊一次只跑一个回合。
      assert.equal(prompts.length, 1, 'worker must be dispatched before planner narration')
      return '按用户的补充重做。'
    },
    integrate: async () => {},
    enqueue: task => task(),
  })
  // 重做消息是这一拍的唯一身份：同一条重做消息重试时，规划师只被叫一次。
  store.appendMessage('room-1', { kind: 'rework', meta: { stage: 0 }, text: '验收退回' })
  await starter.startStage(room, 0, { rework: true, note: '版本号 1.2.0' })
  assert.match(plannerPrompts[0], new RegExp(`${DEFAULT_HUMAN_NAME}补充（原文，必须保留）：版本号 1.2.0`))
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].memberId, 'executor')
  assert.match(prompts[0].prompt, /版本号 1.2.0/)
  await starter.startStage(room, 0, { rework: true, note: '版本号 1.2.0' })
  assert.equal(plannerPrompts.length, 1, 'the same rework beat must not wake the planner twice')

  // 验收员退回的理由不能写成“千寻说的”：消费者看到的是谁说的；
  // 也不为验收员再开一个规划师回合，理由已经随交接发给执行官。
  store.appendMessage('room-1', { kind: 'rework', meta: { stage: 0 }, text: '验收退回' })
  await starter.startStage(room, 0, { rework: true, note: '三处断口', source: 'verifier' })
  assert.equal(plannerPrompts.length, 1, 'a verifier rework must not wake the planner')
  assert.match(prompts.at(-1).prompt, /验收员说上一轮结果不对/)
  assert.doesNotMatch(prompts.at(-1).prompt, new RegExp(`${DEFAULT_HUMAN_NAME}说上一轮结果不对`))
})

test('a stale queued rework never dispatches the worker', async () => {
  const room = makeRoom({
    workers: ['executor'],
    members: [
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', name: 'Exec' } },
    ],
  })
  const store = fakeStore(room)
  const oldBeat = store.appendMessage('room-1', { kind: 'rework', meta: { stage: 0 }, text: '旧退回' })
  store.appendMessage('room-1', { kind: 'rework', meta: { stage: 0 }, text: '新退回' })
  const prompts = []
  const starter = createStageStarter({
    store,
    roomId: 'room-1',
    emit: () => {},
    handoff: { trigger: async () => { prompts.push('sent'); return {} } },
    sendToMember: async () => ({ messageId: 'm' }),
    integrate: async () => {},
    enqueue: task => task(),
  })
  await starter.startStage(room, 0, { rework: true, note: '旧退回', beat: { message: oldBeat.id } })
  assert.deepEqual(prompts, [])
  assert.ok(store.events.some(event => event.type === 'dispatch.stale'))
})

test('a failed branch in a parallel dispatch is requeued by itself', async () => {
  registerWorkspaceProvider('test-live-failed-branch', {
    capabilities: () => ({ candidate: false, merge: true, isolation: 'worktree' }),
    head: () => 'base',
  })
  const room = makeRoom({
    workspace: { provider: 'test-live-failed-branch' },
    orchestration: 'parallel',
    repoPath: '/repo',
    workers: ['executor', 'executor-2'],
    members: [
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', name: 'Exec' } },
      { id: 'executor-2', name: '执行官二号', role: 'worker', roleKind: 'executor', body: { kind: 'base', name: 'Exec2' } },
    ],
  })
  const store = fakeStore(room)
  const sent = []
  const queued = []
  const starter = createStageStarter({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt) => {
      if (memberId === 'executor-2') throw new Error('base busy')
      sent.push(memberId)
      return { messageId: 'm' }
    },
    queueWork: async payload => { queued.push(payload); return true },
    integrate: async () => {},
    enqueue: task => task(),
  })
  await starter.startStage(room, 0)
  assert.deepEqual(sent, ['executor'])
  assert.deepEqual(queued.map(item => item.only), [['executor-2']])
  assert.equal(queued[0].rework, false)
})

test('a failed worker handoff never wakes the planner', async () => {
  const room = makeRoom({
    workers: ['executor'],
    members: [
      { id: 'executor', name: '执行官', role: 'worker', roleKind: 'executor', body: { kind: 'base', name: 'Exec' } },
    ],
  })
  const store = fakeStore(room)
  const plannerPrompts = []
  const starter = createStageStarter({
    store,
    roomId: 'room-1',
    emit: () => {},
    handoff: { trigger: async () => { throw new Error('room busy') } },
    sendToMember: async () => ({ messageId: 'm' }),
    askPlanner: async prompt => { plannerPrompts.push(prompt) },
    integrate: async () => {},
    enqueue: task => task(),
  })
  await assert.rejects(
    () => starter.startStage(room, 0, { rework: true, note: '退回' }),
    /room busy/,
  )
  assert.equal(plannerPrompts.length, 0, 'a failed worker handoff must not wake the planner')
})

test('a verifier pass hands the summary to the planner', async () => {
  const room = makeRoom({
    verifiers: ['verifier'],
    leadMemberId: 'planner',
    members: [
      { "id": "planner", "role": "lead", "roleKind": "planner", body: {"kind":"base","name":"Planner"} },
      { "id": "executor", "role": "worker", "roleKind": "executor", body: {"kind":"base","name":"Exec"} },
      { "id": "verifier", "role": "verifier", "roleKind": "verifier", body: {"kind":"base","name":"Verifier"} },
    ],
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', resultText: '', diff: '' },
  })
  const sent = []
  const sendToMember = async (memberId, prompt) => {
    sent.push({ memberId, prompt })
    return { messageId: `m${sent.length}` }
  }
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember,
    handoff: createHandoff({ store, roomId: 'room-1', sendToMember, emit: () => {} }),
    updateTasks: () => {},
  })
  await review.request(0)
  const reply = [
    'PASS 达标',
    '```json',
    '{"reason":"达标","outsideDiff":"无","coverage":[{"item":"ship it","evidence":"读了改动文件"}],"falsify":[{"command":"node --test"}]}',
    '```',
  ].join('\n')
  assert.equal(await review.consume({ turn: { reply }, memberId: 'verifier', turnId: 't1', room, calls: [proofCall] }), true)
  await new Promise(resolve => setImmediate(resolve))
  const planner = sent.find(item => item.memberId === 'planner')
  assert.ok(planner)
  assert.match(planner.prompt, /验收通过/)
  assert.match(planner.prompt, /总结/)
  assert.equal(sent.some(item => item.memberId === 'executor'), false)
  const summary = store.readAssignments('room-1').find(item => item.reason === 'summary')
  assert.ok(summary, 'pass leaves a summary handoff to the planner')
  assert.equal(summary.toMemberId, 'planner')
  assert.equal(typeof summary.sentAt, 'number')
  const projection = store.events.find(event => (
    event.type === 'handoff.recorded' && event.payload.reason === 'summary'
  ))
  assert.ok(projection)
  assert.match(projection.payload.text, /@\S+/)
})

test('an intermediate stage advances by itself instead of asking the planner to hand off', async () => {
  const room = makeRoom({
    verifiers: ['verifier'],
    stages: [
      { title: 'impl', kind: 'deliverable', state: 'active', deliverable: 'ship it' },
      { title: 'next', kind: 'deliverable', state: 'pending', deliverable: 'ship it' },
      { title: '验收与结论', kind: 'deliverable', state: 'pending' },
    ],
  })
  const store = fakeStore(room)
  store.appendMessage('room-1', {
    kind: 'evidence',
    meta: { stage: 0, kind: 'result', resultText: '', diff: '' },
  })
  const sent = []
  const advanced = []
  const review = createReviewCoordinator({
    runCommand: () => ({ status: 'passed' }),
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt, options = {}) => {
      sent.push({ memberId, prompt, options })
      return { messageId: `m${sent.length}` }
    },
    advanceStage: async (_roomId, index) => {
      advanced.push(index)
      return { ok: true }
    },
  })
  await review.request(0)
  const reply = [
    'PASS 达标',
    '```json',
    '{"reason":"达标","outsideDiff":"无","coverage":[{"item":"ship it","evidence":"读了改动文件"}],"falsify":[{"command":"node --test"}]}',
    '```',
  ].join('\n')
  assert.equal(await review.consume({ turn: { reply }, memberId: 'verifier', turnId: 't1', room, calls: [proofCall] }), true)
  await Promise.resolve()
  await Promise.resolve()
  assert.deepEqual(advanced, [0])
  assert.equal(sent.some(item => item.memberId === 'planner'), false)
  assert.equal(sent.some(item => item.options?.intent === 'summary'), false)
})

test('restart resumes a member that already acted instead of rerunning the task', async () => {
  const room = makeRoom({ live: true, busy: false })
  const store = fakeStore(room)
  store.writeAssignment({
    id: 'as-acted', roomId: 'room-1', stageIndex: 0, toMemberId: 'executor', reason: 'dispatch',
    brief: { prompt: '从头做一遍' }, sentAt: 100, context: {}, })
  store.appendMessage('room-1', {
    kind: 'activity', authorId: 'executor', ts: 200, text: 'Bash',
  })
  const sent = []
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async (memberId, prompt, options = {}) => {
      sent.push({ memberId, prompt, options })
      return { messageId: `m${sent.length}` }
    },
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
  })
  await turns.resume()
  assert.equal(sent.length, 1)
  assert.match(sent[0].prompt, /继续刚才/)
  assert.equal(sent[0].options.sendId, 'resume-as-acted')
})

test('a resume whose send fails is not marked as already resumed', async () => {
  const room = makeRoom({ live: true, busy: false })
  const store = fakeStore(room)
  store.writeAssignment({
    id: 'as-send-fails', roomId: 'room-1', stageIndex: 0, toMemberId: 'executor', reason: 'dispatch',
    brief: { prompt: '从头做一遍' }, sentAt: 100, context: {},
  })
  const turns = createLiveTurns({
    store,
    roomId: 'room-1',
    emit: () => {},
    sendToMember: async () => { throw new Error('base down') },
    commands: { run: async () => ({}) },
    files: { exists: () => false, read: () => Buffer.from('') },
  })
  await turns.resume()
  // 没送出去就不能记“已接过”：否则下一次重启会直接判成“仍然没有产出”，任务永远回不来。
  const assignment = store.readAssignments('room-1').find(item => item.id === 'as-send-fails')
  assert.equal(assignment.resumedAt ?? null, null)
  assert.equal(assignment.closeReason ?? null, null)
})

test('a second zero-output restart stops instead of sending the task again', async () => {
  const room = makeRoom({ live: true, busy: false })
  const store = fakeStore(room)
  store.writeAssignment({
    id: 'as-quiet', roomId: 'room-1', stageIndex: 0, toMemberId: 'executor', reason: 'dispatch',
    roomType: 'studio',
    brief: { prompt: '从头做一遍' }, sentAt: 100, context: {}, resumedAt: 1,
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
  await turns.resume()
  assert.equal(sent.length, 0)
  assert.equal(store.readAssignments('room-1').find(item => item.id === 'as-quiet').closeReason, 'failed')
  assert.ok(store.messages.some(message => /仍然没有产出/.test(message.text ?? '')))
})

test('a resume does not start a stage while a decision is open', async () => {
  const room = makeRoom({
    live: true,
    workRound: { id: 'round-1', status: 'active' },
    pendingDecision: { status: 'open', stage: 0, question: '选哪条？' },
  })
  const store = fakeStore(room)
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
  assert.deepEqual(sent, [])
  assert.ok(store.messages.some(message => /这一步现在不能继续/.test(message.text ?? '')))
})

test('a stopped turn is not a delivery: it fails the assignment and never reaches review', async () => {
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
  await turns.captureTurn({
    reply: '已停下',
    turnId: 't-stop',
    toolCalls: 3,
    stopReason: 'stopped',
  }, 'bot-exec')
  // 被停下的回合不是结果：不写证据、不送给验收员。
  assert.ok(!store.messages.some(message => message.kind === 'evidence'))
  assert.ok(!sent.some(item => item.memberId === 'verifier'))
  assert.equal(store.readAssignment('as-1').closeReason, 'failed')
  assert.ok(store.messages.some(message => (
    message.kind === 'system' && /没有跑完/.test(message.text ?? '')
  )))
})

test('a merge conflict stops integration with a concrete room conflict', async () => {
  let merges = 0
  registerWorkspaceProvider('test-integration-conflict', {
    capabilities: () => ({ merge: true }),
    integrate: () => {
      merges += 1
      return { ok: false, files: ['src/app.js'] }
    },
    head: () => 'head-1',
    rangeChanges: async () => ({ diff: '', files: [], manifest: [] }),
  })
  const room = makeRoom({
    workspace: { provider: 'test-integration-conflict' },
    repoPath: '/repo',
    sourceRepo: '/src',
    branches: { executor: 'crew/room/executor' },
    worktrees: { executor: '/wt/executor' },
  })
  const store = fakeStore(room)
  const integrator = createStageIntegrator({
    store,
    roomId: 'room-1',
    emit: () => {},
    markProgress: () => {},
    requestReview: async () => {},
    run: async () => ({ exit: 0 }),
  })
  await integrator.integrate({ stageIndex: 0, workers: ['executor'], base: 'head-0', turnId: 't1' })
  assert.equal(store.current.mergeConflict.files[0], 'src/app.js')
  assert.equal(store.messages.some(message => message.kind === 'evidence'), false)
  // 冲突挂着时，后续回合不能再自动试一次合并，把人的决定挤掉。
  await integrator.integrate({ stageIndex: 0, workers: ['executor'], base: 'head-0', turnId: 't2' })
  assert.equal(merges, 1)
})
