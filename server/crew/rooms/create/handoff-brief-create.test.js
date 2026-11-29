import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeRequest } from './input.js'
import { alignmentPrompt, directPrompt } from './prompts.js'
import { roomBulletin } from '../kinds.js'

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

  const aligned = alignmentPrompt('发布检查清单', handoffBrief)
  assert.match(aligned, /交接简报/)
  assert.match(aligned, /分歧：是否自动回滚/)
  // 对齐回合提交方案和队伍，不再手写一份计划再 @ 下一位。
  assert.match(aligned, /lodge_gate_submit_plan/)
  assert.match(aligned, /工作包/)
  assert.match(aligned, /执行官们（含 engine\/model）/)
  assert.match(aligned, /验收员由平台按阶段结构开/)
  assert.match(aligned, /不要 @ 任何人/)
  assert.match(aligned, /平台会校验/)
  assert.doesNotMatch(aligned, /系统会把计划交给执行官/)

  const direct = directPrompt('发布检查清单', true, handoffBrief)
  assert.match(direct, /交接简报/)
  assert.match(direct, /约束：单文件/)
})

test('the project acceptance suite reaches the planner', () => {
  const aligned = alignmentPrompt('发布检查', null, [], [{ statement: '能跑', command: 'npm test' }])
  assert.match(aligned, /这个项目已经验证过的检查/)
  assert.match(aligned, /npm test — 能跑/)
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
  const prompt = alignmentPrompt('发布检查清单', 'manual', '')
  assert.match(prompt, /lodge_gate_submit_plan/)
  assert.match(prompt, /交付物/)
  assert.match(prompt, /用户不选成员|不要 @ 任何人/)
  assert.match(prompt, /平台会校验、开通成员并开始第一步/)
  assert.doesNotMatch(prompt, /下一步做什么、交给谁/)
})

test('the engine line keeps engine and model apart when the model id has a slash', () => {
  // 真房教训：模型 id 带斜杠（deepseek/deepseek-flash）时，写成 engine/model 的串会被拆错，
  // 规划师把厂商名填进 engine，方案被退回两次后房间停住。
  const prompt = alignmentPrompt('写 hello.txt', null, [
    { id: 'pi', available: true, models: { default: 'deepseek/deepseek-flash' } },
  ])
  assert.match(prompt, /可用引擎（engine）与默认模型（model）：pi → deepseek\/deepseek-flash/)
  assert.match(prompt, /engine 只填箭头左边那一项/)
  assert.match(prompt, /带斜杠也照抄，不要拆开/)
  assert.doesNotMatch(prompt, /pi\/deepseek\/deepseek-flash/)
  // 没有可用引擎时不写这一行，不留一句空话。
  assert.doesNotMatch(alignmentPrompt('写 hello.txt', null, []), /可用引擎/)
})


test('the team rule tells the planner to fix its own plan instead of asking the user', () => {
  const prompt = alignmentPrompt('ship it', null, [])
  assert.match(prompt, /两个包改同一批文件、或互相依赖，就并成一个包、一位执行官/)
  assert.match(prompt, /不要拿包怎么拆、要几位执行官去问用户/)
})
