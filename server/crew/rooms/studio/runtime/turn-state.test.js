import test from 'node:test'
import assert from 'node:assert/strict'
import { submitPlanOf } from '../../../../../shared/gate.js'
import { createTurnState } from './turn-state.js'

const state = () => createTurnState({ store: {}, roomId: 'room-1', emit: () => {} })

test('a cut tool preview is replaced by the full submission the gate stored', () => {
  const args = {
    contract: {
      outcomes: [{ id: 'title-size-28', statement: '标题 28px', observable: '.title 为 28px', acceptance: { kind: 'judgment', why: '看渲染结果' } }],
      boundaries: ['只改样式'],
      nonGoals: ['不改结构'],
      assumptions: [],
    },
    plan: { stages: [{ title: '改字号', deliverable: '标题 28px', clauseIds: ['title-size-28'], packages: [{ title: '改 CSS', files: ['draft/report.html'], clauseIds: ['title-size-28'], executor: 'main' }] }] },
    crew: { executors: [{ id: 'main', engine: 'claude', model: 'x' }], verifiers: [{ engine: 'pi', model: 'y' }] },
  }
  const submissionId = 'sub-1'
  const turns = state()
  // 活动里只有界面预览；完整提交来自回合回执。
  turns.trackTool({
    kind: 'activity',
    turnId: 'turn-1',
    tool: {
      name: 'mcp__lodge_gate__submit_plan',
      input: '{"plan":{"stages":[{"packages":[{"clauseIds":["[additional data omitted]"]}]}]}}',
    },
  })
  // 回执带全量入参：预览被截断了也能拿到真方案。
  turns.applyReceipt('turn-1', {
    submissions: [{ tool: 'mcp__lodge_gate__submit_plan', submissionId, input: JSON.stringify(args) }],
  })
  const call = turns.turns.get('turn-1')[0]
  assert.deepEqual(JSON.parse(call.input), args)
  const result = submitPlanOf(turns.turns.get('turn-1'))
  assert.equal(result.error, undefined)
  assert.equal(result.proposal.plan.stages[0].packages[0].clauseIds[0], 'title-size-28')
})

test('a completed tool call replaces the started preview for the same item', () => {
  const args = {
    contract: {
      outcomes: [{ id: 'title-size-28', statement: '标题 28px', observable: '.title 为 28px', acceptance: { kind: 'judgment', why: '看渲染结果' } }],
      boundaries: ['只改样式'],
      nonGoals: ['不改结构'],
      assumptions: [],
    },
    plan: { stages: [{ title: '改字号', deliverable: '标题 28px', clauseIds: ['title-size-28'], packages: [{ title: '改 CSS', files: ['draft/report.html'], clauseIds: ['title-size-28'], executor: 'main' }] }] },
    crew: { executors: [{ id: 'main', engine: 'claude', model: 'x' }], verifiers: [{ engine: 'pi', model: 'y' }] },
  }
  const submissionId = 'sub-1'
  const turns = state()
  const base = {
    kind: 'activity',
    turnId: 'turn-4',
    tool: { id: 'call-1', name: 'mcp__lodge_gate__submit_plan', input: '{"truncated":true}' },
  }
  turns.trackTool(base)
  turns.trackTool(base)
  turns.applyReceipt('turn-4', {
    submissions: [{ tool: 'mcp__lodge_gate__submit_plan', submissionId, input: JSON.stringify(args) }],
  })
  assert.equal(turns.turns.get('turn-4').length, 1)
  assert.deepEqual(JSON.parse(turns.turns.get('turn-4')[0].input), args)
})

test('each receipt replaces its own call, not all of them the first one', () => {
  const turns = state()
  const clipped = JSON.stringify({ summary: '交回', files: ['a.js'], checks: [{ outcomeId: 'c1', command: 'node -e "import(./src/a.js' }] })
  const first = JSON.stringify({ summary: '交回一版', files: ['a.js'], checks: [{ outcomeId: 'c1', command: 'node -e "console.log(1)"' }] })
  const second = JSON.stringify({ summary: '再交一版', files: ['a.js'], checks: [{ outcomeId: 'c1', command: 'node -e "console.log(2)"' }] })
  turns.trackTool({ kind: 'activity', turnId: 'turn-5', tool: { id: 'c-1', name: 'mcp__lodge_gate__submit_work', input: first } })
  turns.trackTool({ kind: 'activity', turnId: 'turn-5', tool: { id: 'c-2', name: 'mcp__lodge_gate__submit_work', input: clipped } })
  turns.applyReceipt('turn-5', {
    submissions: [
      { tool: 'mcp__lodge_gate__submit_work', submissionId: 'sub-1', input: first },
      { tool: 'mcp__lodge_gate__submit_work', submissionId: 'sub-2', input: second },
    ],
  })
  const calls = turns.turns.get('turn-5')
  assert.equal(JSON.parse(calls[1].input).summary, '再交一版')
  assert.equal(JSON.parse(calls[1].input).checks[0].command, 'node -e "console.log(2)"')
})

test('a call without a gate receipt keeps its activity input', () => {
  const turns = state()
  turns.trackTool({
    kind: 'activity',
    turnId: 'turn-2',
    tool: { name: 'Bash', input: '{"command":"ls"}' },
  })
  assert.equal(turns.turns.get('turn-2')[0].input, '{"command":"ls"}')
})

test('a receipt without a usable submission leaves the preview alone', () => {
  const turns = state()
  turns.trackTool({
    kind: 'activity',
    turnId: 'turn-3',
    tool: {
      name: 'mcp__lodge_gate__submit_plan',
      input: '{"truncated":true}',
    },
  })
  turns.applyReceipt('turn-3', { submissions: [{ tool: 'mcp__lodge_gate__submit_plan', submissionId: 'missing' }] })
  assert.equal(turns.turns.get('turn-3')[0].input, '{"truncated":true}')
})

const planInput = JSON.stringify({
  contract: {
    outcomes: [{
      id: 'c1',
      statement: '能跑',
      observable: '退出码为 0',
      acceptance: { kind: 'judgment', why: '看输出' },
    }],
    boundaries: ['只改一处'],
    nonGoals: ['不做别的'],
  },
  plan: {
    stages: [{
      title: '实现',
      deliverable: '能跑',
      clauseIds: ['c1'],
      packages: [{ title: '包', files: ['src/a.js'], clauseIds: ['c1'], executor: 'main' }],
    }],
  },
  crew: { executors: [{ id: 'main', engine: 'claude' }] },
})

test('a lost tool event is recovered from the receipt', () => {
  const turns = state()
  turns.applyReceipt('turn-lost', {
    toolCalls: [{ name: 'mcp__lodge_gate__submit_plan', ok: true }],
    submissions: [{ tool: 'mcp__lodge_gate__submit_plan', submissionId: 'sub-lost', input: planInput }],
  })
  const calls = turns.turns.get('turn-lost')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].fromReceipt, true)
  assert.equal(calls[0].ok, true)
  assert.equal(submitPlanOf(calls).error, undefined)
})

test('a refused submit_plan call is not taken as a submitted plan', () => {
  const turns = state()
  turns.trackTool({
    kind: 'activity',
    turnId: 'turn-refused-plan',
    ok: false,
    tool: { name: 'mcp__lodge_gate__submit_plan', input: planInput },
  })
  assert.equal(submitPlanOf(turns.turns.get('turn-refused-plan')), null)
})

test('a refused tool is not recovered from the receipt', () => {
  const turns = state()
  turns.applyReceipt('turn-refused', {
    toolCalls: [{ name: 'mcp__lodge_gate__submit_plan', ok: false }],
    submissions: [{ tool: 'mcp__lodge_gate__submit_plan', submissionId: 'sub-refused', input: planInput }],
  })
  assert.equal(turns.turns.has('turn-refused'), false)
})

test('a late tool event replaces the receipt copy instead of adding a second one', () => {
  const turns = state()
  turns.applyReceipt('turn-late', {
    toolCalls: [{ name: 'mcp__lodge_gate__submit_plan', ok: true }],
    submissions: [{ tool: 'mcp__lodge_gate__submit_plan', submissionId: 'sub-late', input: planInput }],
  })
  turns.trackTool({
    kind: 'activity',
    turnId: 'turn-late',
    tool: { name: 'mcp__lodge_gate__submit_plan', input: '{"preview":true}' },
    ok: true,
  })
  const calls = turns.turns.get('turn-late')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].fromReceipt, undefined)
  assert.equal(calls[0].input, '{"preview":true}')
})

test('pausing clears the open question through the round, not the room', () => {
  const room = {
    id: 'room-1',
    state: 'active',
    roomType: 'studio',
    noProgress: 5,
    turnCount: 0,
  }
  const round = {
    id: 'round-1',
    status: 'active',
    stages: [{ state: 'active' }],
    openQuestion: '谁来定？',
    turnCount: 0,
  }
  const composed = () => ({ ...room, ...round, workRound: round })
  const store = {
    readRoom: () => composed(),
    // 真实 store 里 updateRoom 会拒绝轮次字段；这里只写房间字段。
    updateRoom: (_id, mutate) => {
      const change = mutate(room)
      return change === null ? null : composed()
    },
    updateRound: (_id, mutate) => {
      const change = mutate(round)
      return change === null ? null : composed()
    },
    appendMessage: () => {},
  }
  const turns = createTurnState({ store, roomId: 'room-1', emit: () => {} })
  turns.recordTurn(false)
  assert.equal(room.state, 'paused')
  assert.equal(round.openQuestion, null, '轮次字段由事件清')
  assert.equal('openQuestion' in room, false, '房间 payload 不写轮次字段')
})
