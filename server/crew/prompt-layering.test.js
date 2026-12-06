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
  assert.ok(alignmentPrompt(taskPackageOf({ room: { id: 'r', roomType: 'studio', goal: '做导出', stages: [], members: [], plan: null } })).length <= 900)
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
