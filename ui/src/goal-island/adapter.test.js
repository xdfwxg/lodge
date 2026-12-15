import assert from 'node:assert/strict'
import test from 'node:test'
import { islandLiveOf, toIslandGoal } from './adapter.js'

const room = over => ({
  id: 'room-1',
  name: '目标岛验证',
  goal: '创建一个文件',
  state: 'active',
  leadMemberId: 'lead',
  members: [
    { id: 'lead', name: '规划师', role: 'lead', roleKind: 'planner' },
    { id: 'worker', name: '执行官', role: 'worker', roleKind: 'executor' },
    { id: 'verifier', name: '验收员', role: 'verifier', roleKind: 'verifier' },
  ],
  stages: [
    { title: '目标对齐', kind: 'decision', state: 'passed' },
    { title: '创建文件', kind: 'deliverable', state: 'active' },
    { title: '验收与结论', kind: 'decision', state: 'pending' },
  ],
  messages: [],
  busyMembers: [],
  ...over,
})

test('a studio room becomes the island goal shape', () => {
  const goal = toIslandGoal(room())
  assert.equal(goal.status, 'active')
  assert.equal(goal.current, 1)
  assert.equal(goal.objective, '创建一个文件')
  assert.deepEqual(goal.stages.map(stage => stage.title), ['目标对齐', '创建文件', '验收与结论'])
  assert.equal(goal.stages[1].status, 'active')
  assert.equal(goal.stages[1].kind, 'deliverable')
  assert.equal(goal.stages[1].tasks, undefined)
})

test('an executing member overrides a stale planner plan on the island', () => {
  const live = islandLiveOf(room({
    items: [{ id: 'plan-1', kind: 'plan', at: 1, summary: 'assets/bird.png 要重画' }],
    workState: { phase: 'acting', acting: { memberId: 'worker', kind: 'turn' } },
    messages: [{
      id: 'activity-1',
      kind: 'activity',
      authorId: 'worker',
      ts: Date.now() - 5_000,
      meta: { action: 'exec', target: 'python3 render.py' },
    }],
  }))
  assert.match(live.text, /执行官/)
  assert.match(live.text, /运行命令 python3 render\.py/)
  assert.doesNotMatch(live.text, /规划师在排期/)
})

test('without a live turn the island still reads the latest item', () => {
  const live = islandLiveOf(room({
    items: [{ id: 'plan-1', kind: 'plan', at: 1, summary: 'assets/bird.png 要重画' }],
  }))
  assert.match(live.text, /规划师在排期/)
})

test('a chat room does not borrow the studio live line for its host', () => {
  // 真房：聊天室里主持人正在看输入，岛上却出现工作室兜底的“规划师 · 正在处理”。
  const live = islandLiveOf({
    id: 'room-lodge',
    name: 'Lodge',
    roomType: 'chat',
    modeCapabilities: { stages: false },
    state: 'active',
    hostLabel: 'Lodge',
    members: [],
    messages: [{ id: 'm1', kind: 'chat', authorId: 'you', text: '在吗', ts: Date.now() }],
    chat: { phase: 'discussing', hostThinking: true },
  })
  assert.equal(live, null)
})

test('the island carries no check mechanics or side detail', () => {
  const goal = toIslandGoal(room({
    messages: [{ id: 'e1', kind: 'evidence', meta: { kind: 'command', stage: 1, command: 'test -f hello.txt', exit: 0 } }],
    plan: { done: ['创建 hello.txt'] },
    brief: { constraints: ['验收命令: test -f hello.txt', '不要改接口'] },
  }))
  assert.equal(goal.checks, undefined)
  assert.equal(goal.acceptance, undefined)
  assert.equal(goal.deliverables, undefined)
  assert.equal(goal.constraints, undefined)
  assert.equal(goal.summary, undefined)
})

test('a live studio round never reads as idle', () => {
  assert.equal(toIslandGoal(room({ busyMembers: ['worker'], round: 1 })).barLabel, undefined)
  assert.equal(toIslandGoal(room({ busyMembers: [], round: 1 })).barLabel, undefined)
  assert.equal(toIslandGoal(room({ busyMembers: [], round: 1, needsYou: { kind: 'decision' } })).barLabel, '等你决定')
  assert.equal(toIslandGoal(room({ busyMembers: [], round: 1, state: 'paused' })).barLabel, '已暂停')
  assert.equal(toIslandGoal(room({ busyMembers: [], round: 1, state: 'stopped' })).barLabel, '已停止')
  assert.equal(toIslandGoal(room({ busyMembers: [], round: 1, state: 'idle' })).barLabel, '空闲中')
})

test('a room with no active round is simply idle', () => {
  assert.equal(toIslandGoal(room({
    state: 'idle',
    activeRoundId: null,
    round: 0,
    busyMembers: [],
  })).barLabel, '空闲中')
})

test('a completed room still reports all stages passed', () => {
  const complete = room({
    state: 'idle',
    activeRoundId: null,
    workRound: { id: 'round-1', status: 'completed' },
    stages: room().stages.map(stage => ({ ...stage, state: 'passed' })),
    delivery: { name: '设置页保存', artifacts: [{ path: 'out/设置页.html' }, { path: 'out/a.css' }] },
  })
  const goal = toIslandGoal(complete)
  assert.equal(goal.status, 'complete')
  assert.equal(goal.stages.every(stage => stage.status === 'passed'), true)
  // 岛上也要读得到“交付了什么”，不只是一句“已交付”；长了就用主产物 + 数量。
  assert.equal(goal.result, '设置页.html 等 2 个文件')
  assert.equal(toIslandGoal(room()).result, '')
})

test('a new active round is not delivered while the previous one completed', () => {
  const next = room({
    state: 'active',
    activeRoundId: 'round-2',
    workRound: { id: 'round-2', status: 'active' },
    rounds: [{ id: 'round-1', status: 'completed' }],
    stages: [
      { title: '目标对齐', kind: 'decision', state: 'passed' },
      { title: '第二件事', kind: 'deliverable', state: 'active' },
      { title: '验收与结论', kind: 'decision', state: 'pending' },
    ],
  })
  const goal = toIslandGoal(next)
  assert.equal(goal.status, 'active')
  assert.notEqual(goal.barLabel, '已交付')
})
