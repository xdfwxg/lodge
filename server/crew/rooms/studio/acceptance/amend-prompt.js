import { INTERNAL_PROMPT_MARKER } from '../../../internal-prompts.js'
import { CONTRACT_EXAMPLE_RULE } from '../../../../../shared/contract.js'
import { STAGE_STATE } from '../../../../../shared/states.js'
import { sanitizeUntrusted } from '../../../../../shared/untrusted-text.js'
import { stepHeadingAt } from '../../../../../shared/step-label.js'

// 契约缺陷退回规划师的唯一话术：哪一步、哪些要求没被盯住、改完平台做什么。
// 覆盖缺口是“判据没盯住要求”，不是实现写错：规划师决定这条要求由检查证明，还是交给人判。
export const amendAcceptancePrompt = ({
  stageIndex,
  stageTitle,
  gaps = [],
  room = null,
  recovery = '改完平台会重新复核；改成要检查证明的，平台会先退回执行官补命令',
}) => [
  `${stepHeadingAt(room?.stages, stageIndex, { title: sanitizeUntrusted(stageTitle, 120), maxTitle: 120 }) || `第 ${stageIndex + 1} 步`}被退回，但问题不在交付，在契约的验收方式。`,
  ...(room === null
    ? []
    : [
      '当前契约：',
      ...(room.plan?.contract?.outcomes ?? []).map(outcome => `- [${sanitizeUntrusted(outcome.id, 40)}] ${sanitizeUntrusted(outcome.statement, 300)}`),
      '当前计划：',
      ...(room.stages ?? []).map((stage, at) => `- ${stepHeadingAt(room.stages, at, { title: sanitizeUntrusted(stage?.title, 80), maxTitle: 80 }) || `阶段 ${at + 1}`}${stage?.state === STAGE_STATE.passed ? '（已过）' : ''}`),
    ]),
  ...(Array.isArray(gaps) && gaps.length > 0
    ? [
      '覆盖缺口：',
      ...gaps.map(gap => `- [${sanitizeUntrusted(gap.clauseId ?? '', 40)}] ${sanitizeUntrusted(gap.why ?? '', 300)}`),
    ]
    : []),
  '你是规划师：改这一条要求的验收方式，不要让人重做已经做对的东西。',
  '调用 lodge_gate_amend_acceptance（基座可能显示为 mcp__lodge_gate__amend_acceptance），outcomeId 填方括号里的 id：',
  `- 能亲眼看到的：kind="evidence"，同时给一组 examples（每项 input 和 expect；一条正常路径、几条边界，input 写用户会做的操作或在哪看，expect 写应当看到的结果；例子是期望不是命令，平台不执行它，验收员对照执行官交回的实际输出判）；${CONTRACT_EXAMPLE_RULE}`,
  '- 只能人判断的：kind="judgment"，why 一句话说清为什么机器判不了。',
  `${recovery}；不要改文件，不要 @ 任何人。`,
  INTERNAL_PROMPT_MARKER,
].join('\n')
