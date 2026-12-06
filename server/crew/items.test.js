import assert from 'node:assert/strict'
import test from 'node:test'
import { roomItemsOf } from './items.js'

const room = {
  id: 'room-1',
  roomType: 'studio',
  goal: '保存后刷新仍生效',
  members: [
    { id: 'planner', name: '规划师', role: 'lead', roleKind: 'planner' },
    { id: 'worker', name: '执行官', role: 'worker', roleKind: 'executor' },
    { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier' },
  ],
  stages: [
    { title: '目标对齐', kind: 'decision', spine: true },
    { title: '实现', kind: 'deliverable', stepId: 'goal-1:step-0', contractRevision: 2 },
    { title: '验收', kind: 'decision', spine: true },
  ],
  goalState: { id: 'goal-1' },
  workRound: {
    id: 'round-1',
    goalId: 'goal-1',
    plan: { contract: { revision: 2 } },
    planRevision: 1,
    startedAt: 1,
  },
  pendingDecision: {
    id: 'decision-1',
    status: 'open',
    source: 'planner',
    question: '选哪个方案？',
    askedAt: 10,
  },
}

const messages = [
  {
    id: 'e1', kind: 'evidence', authorId: 'worker', seq: 2, ts: 3,
    text: '交回 hello.txt',
    meta: { kind: 'result', stage: 1, assignmentId: 'as-1', changedFiles: ['hello.txt'] },
  },
  {
    id: 'v1', kind: 'verdict', authorId: 'verifier', seq: 3, ts: 4,
    text: '通过',
    meta: { stage: 1, pass: true, evidenceId: 'e1' },
  },
  { id: 'c1', kind: 'chat', authorId: 'worker', seq: 4, ts: 5, text: '写好了' },
  { id: 'x1', kind: 'chat', authorId: 'executor', seq: 5, ts: 6, text: 'file-write-create /tmp/x' },
  {
    id: 'd1', kind: 'system', authorId: 'worker', seq: 6, ts: 7,
    text: '被运行限制挡住：试过写 /tmp/x',
    meta: { kind: 'denial', operation: 'file-write-create', target: '/tmp/x' },
  },
]

const items = roomItemsOf({ room, messages })

test('the plan starts the chain with its owner and goal id', () => {
  const plan = items[0]
  assert.equal(plan.kind, 'plan')
  assert.equal(plan.actor, 'planner')
  assert.equal(plan.goalId, 'goal-1')
  assert.equal(plan.summary, room.goal)
})

test('a handoff keeps who, to whom, which step and the card text', () => {
  const handoff = roomItemsOf({
    room,
    messages: [],
    events: [{
      id: 'ev-h', roundId: 'round-1', type: 'handoff.recorded', seq: 1, at: 2,
      payload: { from: 'planner', to: ['worker'], stage: 1, text: '@执行官 第 2 步「实现」交给你。' },
    }],
  }).find(item => item.id === 'ev-h')
  assert.equal(handoff.kind, 'handoff')
  assert.equal(handoff.actor, 'planner')
  assert.equal(handoff.actorName, '规划师')
  assert.equal(handoff.from, 'planner')
  assert.deepEqual(handoff.to, ['worker'])
  assert.equal(handoff.stageIndex, 1)
  assert.equal(handoff.stepId, 'goal-1:step-0')
  assert.equal(handoff.stepTitle, '实现')
  assert.equal(handoff.contractRevision, 2)
  assert.match(handoff.summary, /@执行官/)
})

test('work and review carry their member, step and detail reference', () => {
  const work = items.find(item => item.id === 'e1')
  assert.equal(work.kind, 'work')
  assert.equal(work.actor, 'worker')
  assert.equal(work.stepId, 'goal-1:step-0')
  assert.equal(work.attemptId, 'as-1')
  assert.deepEqual(work.links, { files: ['hello.txt'] })
  assert.deepEqual(work.detailRef, { kind: 'message', id: 'e1' })

  const review = items.find(item => item.id === 'v1')
  assert.equal(review.kind, 'review')
  assert.equal(review.actor, 'verifier')
  assert.equal(review.stepTitle, '实现')
})

test('talk is kept only when it has a real member; the raw unknown bubble is dropped', () => {
  assert.equal(items.some(item => item.id === 'c1' && item.kind === 'talk'), true)
  assert.equal(items.some(item => item.id === 'x1'), false)
})

test('a denial becomes an owned block, not an anonymous chat', () => {
  const block = items.find(item => item.id === 'd1')
  assert.equal(block.kind, 'block')
  assert.equal(block.status, 'blocked')
  assert.equal(block.actor, 'worker')
  assert.equal(block.completedAt, null)
})

test('a pending decision is the last item with one action', () => {
  const decision = items.at(-1)
  assert.equal(decision.kind, 'decision')
  assert.equal(decision.actor, 'planner')
  assert.equal(decision.status, 'running')
  assert.equal(decision.action, 'open-decision')
  assert.equal(decision.summary, '选哪个方案？')
})

test('every main-chain item has an owner', () => {
  assert.ok(items.length > 0)
  assert.equal(items.every(item => typeof item.actor === 'string' && item.actor !== ''), true)
})

test('a delivery closes the chain with one goal-level result', () => {
  const deliveredRoom = {
    ...room,
    pendingDecision: null,
    workRound: { ...room.workRound, completedAt: 20 },
  }
  const withResult = roomItemsOf({ room: deliveredRoom, messages, delivery: { name: '保存后刷新仍生效' } })
  const result = withResult.at(-1)
  assert.equal(result.kind, 'result')
  assert.equal(result.scope, 'goal')
  assert.equal(result.actor, 'platform')
  assert.equal(result.summary, '保存后刷新仍生效')
})

test('a speaker change without a handoff event still gets a handoff card', () => {
  // 规划师被义务叫醒、成员在群里直接回话，都可能只有一条消息、没有 handoff 事件。
  // 时间线上换人就必须有一张交接卡，不能让人凭空出现。
  const changed = roomItemsOf({
    room,
    messages: [
      { id: 'e1', kind: 'evidence', authorId: 'worker', seq: 1, ts: 1, text: '交回', meta: { stage: 1 } },
      { id: 'p1', kind: 'chat', authorId: 'planner', seq: 2, ts: 2, text: '先补检查' },
      { id: 'v1', kind: 'verdict', authorId: 'verifier', seq: 3, ts: 3, text: '退回', meta: { stage: 1, pass: false } },
    ],
  })
  const cards = changed.filter(item => item.kind === 'handoff' && item.source?.kind === 'derived')
  assert.ok(cards.some(card => card.from === 'worker' && card.to[0] === 'planner'))
  assert.ok(cards.some(card => card.from === 'planner' && card.to[0] === 'verifier'))
  assert.ok(cards.every(card => typeof card.summary === 'string' && card.summary !== ''))
})

test('a new handoff from another member still shows who took over first', () => {
  const withRework = roomItemsOf({
    room,
    messages: [],
    events: [
      {
        id: 'h0', roundId: 'round-1', type: 'handoff.recorded', seq: 1, at: 1,
        payload: { from: 'planner', to: ['worker'], stage: 1, text: '@执行官 交给你。' },
      },
      {
        id: 'e1', roundId: 'round-1', type: 'evidence.recorded', seq: 2, at: 2,
        payload: { id: 'e1', stage: 1, memberId: 'worker', summary: '交回', changedFiles: [] },
      },
      {
        id: 'h1', roundId: 'round-1', type: 'handoff.recorded', seq: 3, at: 3,
        payload: { from: 'planner', to: ['worker'], stage: 1, text: '@执行官 自检没通过，按提示补一下。' },
      },
    ],
  })
  const derived = withRework.filter(item => item.kind === 'handoff' && item.source?.kind === 'derived')
  assert.ok(derived.some(card => card.from === 'worker' && card.to?.[0] === 'planner'))
  assert.ok(withRework.some(item => item.id === 'h1'))
})

test('an explicit handoff covers the next speaker without a duplicate card', () => {
  const withHandoff = roomItemsOf({
    room,
    messages: [],
    events: [
      {
        id: 'h0', roundId: 'round-1', type: 'handoff.recorded', seq: 1, at: 1,
        payload: { from: 'planner', to: ['worker'], stage: 1, text: '@执行官 交给你。' },
      },
      {
        id: 'ev-e', roundId: 'round-1', type: 'evidence.recorded', seq: 2, at: 2,
        payload: { id: 'e1', stage: 1, memberId: 'worker', summary: '交回', changedFiles: [] },
      },
      {
        id: 'h1', roundId: 'round-1', type: 'handoff.recorded', seq: 3, at: 3,
        payload: { from: 'worker', to: ['verifier'], stage: 1, text: '@验收员 请复核。' },
      },
      {
        id: 'ev-v', roundId: 'round-1', type: 'verdict.recorded', seq: 4, at: 4,
        payload: { id: 'v1', stage: 1, verifier: 'verifier', reason: '通过' },
      },
    ],
  })
  const handoffs = withHandoff.filter(item => item.kind === 'handoff')
  assert.deepEqual(handoffs.map(item => item.id), ['h0', 'h1'])
  assert.equal(handoffs.some(item => item.source?.kind === 'derived'), false)
})

test('a handoff to two people does not cover a later return to the first', () => {
  const parallel = roomItemsOf({
    room,
    messages: [
      { id: 'w1', kind: 'chat', authorId: 'worker', seq: 2, ts: 2, text: '我这份好了' },
      { id: 'v1', kind: 'chat', authorId: 'verifier', seq: 3, ts: 3, text: '我看完了' },
      { id: 'w2', kind: 'chat', authorId: 'worker', seq: 4, ts: 4, text: '再补一句' },
    ],
    events: [{
      id: 'h1', roundId: 'round-1', type: 'handoff.recorded', seq: 1, at: 1,
      payload: { from: 'planner', to: ['worker', 'verifier'], stage: 1, text: '@执行官、@验收员 交给你们。' },
    }],
  })
  const cards = parallel.filter(item => item.kind === 'handoff' && item.source?.kind === 'derived')
  assert.equal(cards.length, 1)
  assert.equal(cards[0].from, 'verifier')
  assert.deepEqual(cards[0].to, ['worker'])
})

test('room events drive the structured items; messages only add talk', () => {
  const fromEvents = roomItemsOf({
    room,
    messages: [
      { id: 'c1', kind: 'chat', authorId: 'worker', seq: 4, ts: 5, text: '写好了' },
      { id: 'x1', kind: 'chat', authorId: 'executor', seq: 5, ts: 6, text: 'file-write-create /tmp/x' },
    ],
    events: [
      {
        id: 'ev-h', roundId: 'round-1', type: 'handoff.recorded', seq: 1, at: 2,
        payload: { from: 'planner', to: ['worker'], stage: 1, text: '@执行官 第 2 步「实现」交给你。' },
      },
      {
        id: 'ev-e', roundId: 'round-1', type: 'evidence.recorded', seq: 2, at: 3,
        payload: {
          id: 'e1', stage: 1, memberId: 'worker', assignmentId: 'as-1',
          summary: '交回 hello.txt', changedFiles: ['hello.txt'], contractRevision: 2,
        },
      },
      {
        id: 'ev-v', roundId: 'round-1', type: 'verdict.recorded', seq: 3, at: 4,
        payload: { id: 'v1', stage: 1, verifier: 'verifier', pass: true, reason: '通过' },
      },
      {
        id: 'ev-b', roundId: 'round-1', type: 'boundary.denied', seq: 4, at: 6,
        payload: { messageId: 'b1', memberId: 'worker', operation: 'file-write-create', target: '/tmp/x', text: '被运行限制挡住：试过写 /tmp/x' },
      },
    ],
  })
  const handoff = fromEvents.find(item => item.kind === 'handoff')
  assert.equal(handoff.id, 'ev-h')
  assert.equal(handoff.actor, 'planner')
  assert.deepEqual(handoff.to, ['worker'])
  assert.equal(handoff.source.kind, 'event')
  assert.equal(fromEvents.filter(item => item.id === 'ev-h').length, 1)
  assert.equal(fromEvents.find(item => item.id === 'e1').source.kind, 'event')
  assert.equal(fromEvents.find(item => item.id === 'v1').source.kind, 'event')
  const block = fromEvents.find(item => item.id === 'b1')
  assert.equal(block.kind, 'block')
  assert.equal(block.actor, 'worker')
  assert.match(block.summary, /被运行限制挡住/)
  assert.equal(fromEvents.some(item => item.id === 'x1'), false)
  assert.equal(fromEvents.some(item => item.id === 'c1' && item.kind === 'talk'), true)
})

