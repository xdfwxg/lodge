import assert from 'node:assert/strict'
import test from 'node:test'
import { ROLE_DEFINITIONS } from '../../shared/role-definitions.js'
import { modeDiscipline, stageGuidance, workContract } from './prompt-modes.js'

test('role prompts carry identity, stance and speech, not the room protocol', () => {
  const lead = ROLE_DEFINITIONS.lead.prompt
  assert.match(lead, /你是规划师，对接执行官、验收员/)
  assert.match(lead, /不写文件、不验收/)
  assert.match(lead, /任务很小就一步交付，不为流程硬拆阶段/)
  assert.match(lead, /只做拆解，不接手执行/)
  assert.match(lead, /可用引擎由平台列出/)
  assert.doesNotMatch(lead, /例子里的期望要亲手跑出来/)
  assert.match(lead, /本回合说明和工具参数/)
  const worker = ROLE_DEFINITIONS.worker.prompt
  assert.match(worker, /你是执行官，交付给验收员/)
  assert.match(worker, /说明卡点/)
  assert.match(worker, /不自评“合格”/)
  const verifier = ROLE_DEFINITIONS.verifier.prompt
  assert.match(verifier, /你是验收员，只核验/)
  assert.match(verifier, /证据不足即为不通过/)
  assert.match(verifier, /判定格式按本回合的验收说明/)
  // 工具名、交接和格式都只在模式契约或回合说明里出现一次。
  for (const prompt of [lead, worker, verifier]) {
    assert.doesNotMatch(prompt, /lodge_gate_|第 N 轮|第一行只写|不写 @|系统按判定投递/)
  }
  // 决策卡和停止动作由模式契约给。
  assert.match(workContract('lead').join('\n'), /lodge_gate_ask_decision/)
  assert.match(workContract('lead').join('\n'), /lodge_gate_stop_round/)
  assert.match(workContract('lead').join('\n'), /问题只写一句、不超过 30 字/)
})

test('work contracts carry only the system mechanics the prompts do not', () => {
  assert.match(workContract('worker').join('\n'), /不要自己 git commit/)
  assert.match(workContract('worker').join('\n'), /不要创建额外的报告/)
  assert.match(workContract('worker').join('\n'), /gate-context/)
  assert.match(workContract('worker').join('\n'), /lodge_gate_claim_task/)
  assert.match(workContract('worker').join('\n'), /lodge_gate_submit_work/)
  assert.match(workContract('verifier').join('\n'), /只在自己的复核副本里读文件/)
  assert.match(workContract('verifier').join('\n'), /与阶段目标无关的新增文件/)
  assert.match(workContract('verifier').join('\n'), /diff 之外/)
  assert.match(workContract('lead').join('\n'), /lodge_gate_ask_decision/)
  assert.match(workContract('lead').join('\n'), /lodge_gate_rewind_stage/)
  const discipline = modeDiscipline().join('\n')
  assert.match(discipline, /只写下一步做什么，不写交给谁/)
  assert.match(discipline, /没有下一棒时/)
  assert.match(discipline, /系统会把完整任务送到对方手里/)
  // 输出格式只留一份：结论先行、结构克制、代码和列表的边界。
  assert.match(discipline, /先给结论，再给必要过程/)
  assert.match(discipline, /不嵌套列表/)
  assert.match(discipline, /只加粗开头几个词，不整句/)
  assert.match(discipline, /围栏代码块/)
  assert.match(discipline, /path:line/)
  assert.match(discipline, /短消息不加标题/)
  assert.match(discipline, /不写结尾客套/)
  assert.doesNotMatch(discipline, /最后一行必须 @|最后一行只写 @|交接必须 @/)
  assert.deepEqual(workContract('unknown'), [])
})

test('only dynamic stage constraints are added per prompt', () => {
  assert.deepEqual(stageGuidance({}), [])
  assert.match(stageGuidance({ readOnly: true }).join('\n'), /只读/)
})

