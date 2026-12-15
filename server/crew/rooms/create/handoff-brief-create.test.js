import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeRequest } from './input.js'
import { alignmentPrompt, directPrompt } from './prompts.js'
import { taskPackageOf } from '../../task-package.js'
import { roomBulletin } from '../kinds.js'

// 三份提示词都吃任务包；测试也只从任务包造输入，不再走第二条装配路径。
const alignmentTask = (goal, { handoffBrief = null, engines = [], checks = [], priorContracts = [] } = {}) => taskPackageOf({
  room: {
    id: 'room-test',
    roomType: 'studio',
    goal,
    handoffBrief,
    sharedMemory: priorContracts,
    stages: [],
    members: [],
    plan: null,
  },
  engines,
  checks,
})

const handoffBrief = {
  topic: '发布检查清单',
  consensus: ['三组检查'],
  disagreements: ['是否自动回滚'],
  unknowns: ['回滚验证还没跑'],
  constraints: ['单文件'],
  todos: ['写初稿'],
}

test('room creation accepts a six-field handoffBrief and bounds it', () => {
  const result = normalizeRequest({
    goal: '做发布检查清单',
    roomType: 'studio',
    verify: 'manual',
    handoffBrief: {
      topic: '发布检查清单',
      consensus: ['三组检查'],
      disagreements: ['是否自动回滚'],
      unknowns: ['回滚验证还没跑'],
      constraints: ['单文件'],
      todos: ['写初稿'],
    },
  })
  assert.deepEqual(result.handoffBrief, {
    topic: '发布检查清单',
    consensus: ['三组检查'],
    disagreements: ['是否自动回滚'],
    unknowns: ['回滚验证还没跑'],
    constraints: ['单文件'],
    todos: ['写初稿'],
  })
})

test('browser research is system-wide, not a room request field', () => {
  const request = normalizeRequest({ goal: '查机票', verify: 'manual', browser: true, roomAccess: 'allow' })
  assert.equal('browser' in request, false)
  assert.equal('roomAccess' in request, false)
})

test('the handoffBrief is part of the bulletin and the opening prompt', () => {
  const bulletin = roomBulletin('发布检查清单', handoffBrief)
  assert.match(bulletin, /交接简报/)
  assert.match(bulletin, /共识：三组检查/)
  assert.match(bulletin, /未定：回滚验证还没跑/)
  assert.match(bulletin, /待办：写初稿/)

  const aligned = alignmentPrompt(alignmentTask('发布检查清单', { handoffBrief }))
  assert.match(aligned, /交接简报/)
  assert.match(aligned, /分歧：是否自动回滚/)
  // 对齐回合提交方案和队伍，不再手写一份计划再 @ 下一位。
  assert.match(aligned, /lodge_gate_submit_plan/)
  assert.match(aligned, /工作包/)
  assert.match(aligned, /crew\.executors 写执行官（id、engine，从上面选 engine，不写模型）/)
  assert.match(aligned, /验收员平台按风险开/)
  assert.match(aligned, /不要 @ 任何人/)
  assert.match(aligned, /平台会校验/)
  assert.match(aligned, /例子必须能从要求原话直接推出/)
  assert.match(aligned, /删除和替换成 - 结果相同/)
  assert.doesNotMatch(aligned, /系统会把计划交给执行官/)

  const direct = directPrompt(alignmentTask('发布检查清单', { handoffBrief }), true)
  assert.match(direct, /交接简报/)
  assert.match(direct, /约束：单文件/)
})

test('the project acceptance suite reaches the planner', () => {
  const aligned = alignmentPrompt(alignmentTask('发布检查', {
    checks: [{ statement: '能跑', command: 'npm test' }],
  }))
  assert.match(aligned, /这个项目已经验证过的检查/)
  assert.match(aligned, /npm test — 能跑/)
})

test('a prior approved contract reaches the planner as a reusable start', () => {
  const aligned = alignmentPrompt(alignmentTask('再补一版说明', {
    priorContracts: [{
      goal: '补一版发布说明',
      contract: {
        revision: 3,
        outcomes: [{
          id: 'c1',
          statement: '保留 CJK',
          observable: '㐀 → 㐀',
          acceptance: { kind: 'evidence', examples: [{ input: '㐀', expect: '㐀' }] },
        }],
        boundaries: ['只改 src/a.js'],
        nonGoals: [],
        assumptions: [],
      },
    }],
  }))
  assert.match(aligned, /已经交付过的合同/)
  assert.match(aligned, /合同第 3 版/)
  assert.match(aligned, /\[c1\] 保留 CJK/)
  assert.match(aligned, /㐀 → 㐀/)
  assert.match(aligned, /目标不同就忽略/)
})

test('without a handoffBrief the opening prompt stays short', () => {
  assert.doesNotMatch(roomBulletin('发布检查清单'), /交接简报/)
})

test('an empty handoffBrief is not stored', () => {
  const result = normalizeRequest({
    goal: '做发布检查清单',
    roomType: 'studio',
    verify: 'manual',
    handoffBrief: { topic: '', consensus: [], disagreements: [], unknowns: [], constraints: [], todos: [] },
  })
  assert.equal(result.handoffBrief, null)
})

test('the alignment prompt asks the planner to submit a plan and crew', () => {
  const prompt = alignmentPrompt(alignmentTask('发布检查清单'))
  assert.match(prompt, /lodge_gate_submit_plan/)
  assert.match(prompt, /交付物/)
  assert.match(prompt, /用户不选成员|不要 @ 任何人/)
  assert.match(prompt, /平台会校验、开通成员并开始第一步/)
  assert.doesNotMatch(prompt, /下一步做什么、交给谁/)
})

test('the engine line lists engines only, never models', () => {
  // 模型是引擎自己的身体：提示词里不再出现模型名，规划师也就不会写错、写歪。
  const prompt = alignmentPrompt(alignmentTask('写 hello.txt', {
    engines: [{ id: 'pi', available: true, models: { default: 'deepseek/deepseek-flash' } }],
  }))
  assert.match(prompt, /可用引擎（engine）：pi/)
  assert.match(prompt, /模型不用写/)
  assert.doesNotMatch(prompt, /deepseek\/deepseek-flash/)
  // 没有可用引擎时不写这一行，不留一句空话。
  assert.doesNotMatch(alignmentPrompt(alignmentTask('写 hello.txt')), /可用引擎/)
})


test('the team rule tells the planner to fix its own plan instead of asking the user', () => {
  const prompt = alignmentPrompt(alignmentTask('ship it'))
  assert.match(prompt, /同文件或依赖并包/)
  assert.match(prompt, /不要问用户/)
})
