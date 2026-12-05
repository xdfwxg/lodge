import { INTERNAL_PROMPT_MARKER } from '../../../internal-prompts.js'
import { STAGE_STATE } from '../../../../../shared/states.js'
import { sanitizeUntrusted } from '../../../../../shared/untrusted-text.js'
import { stepHeadingAt } from '../../../../../shared/step-label.js'

// 检查全绿、契约例子没对上：两份证明在打架，平台不判谁错。
// 契约的主人是规划师：要么退回执行官（实现没做到），要么改掉例子（契约写错）。
export const exampleMismatchPrompt = ({ stageIndex, stageTitle, examples = [], reason = '', room = null }) => [
  `${stepHeadingAt(room?.stages, stageIndex, { title: sanitizeUntrusted(stageTitle, 120), maxTitle: 120 }) || `第 ${stageIndex + 1} 步`}：平台把执行官交回的检查都跑绿了，但契约自己的例子没对上。`,
  ...(room === null
    ? []
    : [
      '当前契约：',
      ...(room.plan?.contract?.outcomes ?? []).map(outcome => `- [${sanitizeUntrusted(outcome.id, 40)}] ${sanitizeUntrusted(outcome.statement, 300)}`),
      '当前计划：',
      ...(room.stages ?? []).map((stage, at) => `- ${stepHeadingAt(room.stages, at, { title: sanitizeUntrusted(stage?.title, 80), maxTitle: 80 }) || `阶段 ${at + 1}`}${stage?.state === STAGE_STATE.passed ? '（已过）' : ''}`),
    ]),
  ...(examples.length === 0
    ? []
    : [
      '没对上的例子：',
      ...examples.slice(0, 4).map(item => `- [${sanitizeUntrusted(item.id ?? '', 40)}] 期望「${sanitizeUntrusted(item.expect ?? '', 200)}」，实际「${sanitizeUntrusted(item.actual ?? '', 200)}」`),
    ]),
  ...(reason === '' ? [] : [sanitizeUntrusted(reason, 800)]),
  '两份证明打架，平台不替你判谁错。只能选一条：',
  '1. 实现没做到：调用 lodge_gate_submit_decision，decision 写 rework，reason 写清要改什么、怎么算做到。',
  '2. 例子本身写错了（例如 expect 写的是一句话，不是一条命令的输出）：调用 lodge_gate_amend_acceptance，outcomeId 填方括号里的 id，input 写一条能原样重跑的命令、expect 写它应得的输出；平台会按新例子重跑。',
  '实际输出就在上面；不要向人要输出、也不要让执行官贴输出——照着它改例子，或者退回重做。',
  '你手里的工作副本是这一步开工时的只读快照，不含这次交付；判断只依据上面平台的实测输出，不要拿自己的副本下结论。',
  '不要自己改文件，也不要自己验收。',
  INTERNAL_PROMPT_MARKER,
].join('\n')
