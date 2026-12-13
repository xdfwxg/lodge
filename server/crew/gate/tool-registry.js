import { askQuestion, resumeRound } from './tools/simple.js'
import { amendAcceptance } from './tools/amend-acceptance.js'
import { submitPlan } from './tools/submit-plan.js'
import { claimTask } from './tools/claim-task.js'
import { submitWork } from './tools/submit-work.js'
import { requestScope } from './tools/request-scope.js'
import { submitVerdict } from './tools/submit-verdict.js'
import { submitDecision } from './tools/submit-decision.js'
import { askDecision } from './tools/ask-decision.js'
import { rewindStage, stopRound } from './tools/rewind-stop.js'
import { renderImage, compareImages } from './tools/render.js'

// 工具名 → 执行器。schema 仍在 GATE_TOOLS（工具面/提示词面），执行规则在这里；
// 两边名字由 tool-registry.test.js 固定，加工具漏一边就红。
// needsReason：判定、决定、退回、停止这些动作要理由；渲染和比较不需要。
export const TOOL_RUNNERS = new Map([
  ['ask_question', { run: askQuestion }],
  ['resume_round', { run: resumeRound }],
  ['amend_acceptance', { run: amendAcceptance }],
  ['submit_plan', { run: submitPlan }],
  ['claim_task', { run: claimTask }],
  ['submit_work', { run: submitWork }],
  ['request_scope', { run: requestScope }],
  ['submit_verdict', { run: submitVerdict, needsReason: true }],
  ['submit_decision', { run: submitDecision, needsReason: true }],
  ['ask_decision', { run: askDecision, needsReason: true }],
  ['rewind_stage', { run: rewindStage, needsReason: true }],
  ['stop_round', { run: stopRound, needsReason: true }],
  ['render_image', { run: renderImage }],
  ['compare_images', { run: compareImages }],
])
