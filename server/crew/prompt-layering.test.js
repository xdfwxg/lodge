import assert from 'node:assert/strict'
import test from 'node:test'
import { ROLE_DEFINITIONS } from '../../shared/role-definitions.js'
import { CHAT_VOICE } from '../../shared/chat-voice.js'
import { LODGE_HOST_SOUL } from '../../shared/lodge-host.js'
import { studioKind } from './rooms/studio/runtime/kind.js'
import { chatKind } from './rooms/chat/kind.js'
import { hostPrompt, speakerPrompt } from './rooms/chat/prompts.js'
import { hostIntentPrompt } from './rooms/chat/host-intent.js'
import { modeDiscipline, workContract } from './prompt-modes.js'
import { taskPackageOf } from './task-package.js'
import { alignmentPrompt } from './rooms/create/prompts.js'
import { studioWorkerPrompt } from './rooms/studio/runtime/prompts.js'
import { verifierPromptOf } from './rooms/studio/acceptance/review-prompts.js'

// 提示词按层收敛：角色只写身份/立场/说话；模式写系统机制；回合写当场事实；
// 格式常量只留一份。这里锁住边界，避免下一轮又把协议抄回角色或回合里。
test('role prompts stay identity, stance and speech', () => {
  for (const role of ['lead', 'worker', 'verifier']) {
    const prompt = ROLE_DEFINITIONS[role].prompt
    assert.doesNotMatch(prompt, /lodge_gate_|第一行|不写 @|第 N 轮/)
    assert.ok(prompt.length <= 400, `${role} prompt is ${prompt.length} chars`)
  }
  const leadSoul = studioKind.memberSoul({ ...ROLE_DEFINITIONS.lead, prompt: ROLE_DEFINITIONS.lead.prompt })
  assert.match(leadSoul, /只写下一步做什么/)
  assert.match(leadSoul, /lodge_gate_ask_decision/)
  for (const role of ['lead', 'worker', 'verifier']) {
    assert.doesNotMatch(workContract(role).join('\n'), /只写下一步做什么/)
  }
})

test('turn prompts carry facts, not another copy of the role or format', () => {
  const room = { id: 'r', goal: '做导出', plan: { contract: { outcomes: [] } }, stages: [{ title: '实现', kind: 'deliverable', state: 'active', deliverable: '导出' }], members: [] }
  const worker = studioWorkerPrompt({ room, messages: [], memberId: 'w', stage: room.stages[0], index: 0 })
  assert.doesNotMatch(worker, /像给同事发消息|不自评|不要为了合群/)
  assert.ok(worker.length <= 1_000)
  // 目标句子前的 [g1] 是原话的标注，不是额外内容；给这几个字符留余量。
  assert.ok(alignmentPrompt(taskPackageOf({ room: { id: 'r', roomType: 'studio', goal: '做导出', stages: [], members: [], plan: null } })).length <= 910)
})

test('chat style lives in CHAT_VOICE, not in the speaker or host turn prompt', () => {
  const room = { goal: '去哪', members: [{ id: 'a', name: '甲' }] }
  assert.match(CHAT_VOICE, /一条消息只说一个想法/)
  const speaker = speakerPrompt({ room, memberId: 'a', round: 1, turn: 1, turnLimit: 4 })
  assert.doesNotMatch(speaker, /一条消息只说一个想法|加粗|最多 2 个短点/)
  assert.ok(speaker.length <= 250)
  const host = hostPrompt({ room, round: 1, note: '', turnLimit: 4 })
  assert.doesNotMatch(host, /加粗|不超过 100 字/)
  assert.ok(host.length <= 200)
})

test('the hidden Lodge host keeps routing in its soul and facts in the turn prompt', () => {
  assert.match(LODGE_HOST_SOUL, /能开工就开/)
  assert.match(LODGE_HOST_SOUL, /reply 不超过 200 字/)
  const prompt = hostIntentPrompt({ room: { lodge: true, members: [] }, text: '做一份清单', turnLimit: 4 })
  assert.doesNotMatch(prompt, /能开工就开|分流|收束|自动追问/)
  assert.match(prompt, /"action":"open"/)
  assert.ok(prompt.length <= 500)
})

// 最坏情况预算：契约、阶段、约束都取允许的上限时，渲染后的提示词仍要有上界。
// 这不是目标值，是防增长的闸；当前实测（2026-12-08）：worker 12560、verifier 21168、
// alignment 4622。上限比实测多约一成；再长就说明又有内容被抄回提示词。
const WORST_CASE_PROMPT_CAP = Object.freeze({ worker: 14_000, verifier: 24_000, alignment: 5_200 })

const worstCaseTask = () => {
  const text = 'x'.repeat(300)
  const covers = ['a'.repeat(300), 'b'.repeat(300), 'c'.repeat(300)]
  const exampleInput = `example-${'i'.repeat(500)}`
  const outcomes = Array.from({ length: 6 }, (_, index) => ({
    id: `c${index + 1}`,
    statement: text,
    observable: text,
    covers,
    acceptance: {
      kind: 'evidence',
      visual: false,
      examples: [{ input: exampleInput, expect: 'e'.repeat(500) }],
    },
  }))
  const stages = Array.from({ length: 3 }, (_, index) => ({
    title: `阶段${index + 1}`,
    deliverable: text,
    kind: 'deliverable',
    state: 'active',
    clauseIds: outcomes.map(outcome => outcome.id),
    dependsOn: index === 0 ? [] : [index - 1],
    packages: [{ title: '包', files: ['src/a.js'], clauseIds: outcomes.map(outcome => outcome.id) }],
  }))
  const room = {
    id: 'worst-room',
    roomType: 'studio',
    goal: 'g'.repeat(2000),
    plan: {
      contract: {
        outcomes,
        boundaries: ['b'.repeat(300)],
        nonGoals: ['n'.repeat(300)],
        assumptions: ['a'.repeat(300)],
      },
      done: outcomes.map(outcome => outcome.statement),
    },
    stages,
    members: [],
    constraints: Array.from({ length: 6 }, () => 'c'.repeat(300)),
    render: { svg: 'available', html: 'available' },
  }
  const evidence = {
    id: 'e1',
    kind: 'evidence',
    seq: 1,
    meta: {
      stage: 0,
      changedFiles: ['src/a.js'],
      proof: { status: 'verified', entries: [{ entry: 'node check.mjs' }] },
    },
  }
  return { room, stages, outcomes, evidence, exampleInput }
}

test('the worst allowed task still renders under a fixed prompt ceiling', () => {
  const { room, stages, outcomes, evidence, exampleInput } = worstCaseTask()
  const task = taskPackageOf({ room, memberId: 'lead', messages: [], stageIndex: 0, engines: [], checks: [] })
  const worker = studioWorkerPrompt({
    room,
    messages: [],
    memberId: 'w',
    stage: stages[0],
    index: 0,
    workPackage: stages[0].packages[0],
  })
  const verifier = verifierPromptOf({
    room,
    stage: stages[0],
    stageIndex: 0,
    verifier: 'v',
    targets: ['v'],
    ids: ['v'],
    evidence,
    messages: [],
  })
  const alignment = alignmentPrompt(task)
  // 验收例子只留在 gate-context，不跟着提示词走；这是渐进披露的硬约束。
  assert.equal(worker.includes(exampleInput), false, 'worker prompt must not copy acceptance examples')
  assert.equal(verifier.includes(exampleInput), false, 'verifier prompt must not copy acceptance examples')
  assert.ok(worker.length <= WORST_CASE_PROMPT_CAP.worker, `worker prompt ${worker.length} > ${WORST_CASE_PROMPT_CAP.worker}`)
  assert.ok(verifier.length <= WORST_CASE_PROMPT_CAP.verifier, `verifier prompt ${verifier.length} > ${WORST_CASE_PROMPT_CAP.verifier}`)
  assert.ok(alignment.length <= WORST_CASE_PROMPT_CAP.alignment, `alignment prompt ${alignment.length} > ${WORST_CASE_PROMPT_CAP.alignment}`)
  // 契约上限本身没变，防止测试自己把最坏情况缩小成假绿。
  assert.equal(outcomes.length, 6)
  assert.equal(stages.length, 3)
})
