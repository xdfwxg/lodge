import { INTERNAL_PROMPT_MARKER } from '../../../internal-prompts.js'
import { sanitizeUntrusted } from '../../../../../shared/untrusted-text.js'

// 规划师刚改的例子，平台在现在的交付上跑不通。他手里已经有实测输出，
// 该他照实改（或认定交付错了再退回），不能拿一个没验过的期望去指挥执行官。
export const exampleWrittenUnmetPrompt = ({ stageIndex, stageTitle, failures = [] }) => [
  `第 ${stageIndex + 1} 步「${sanitizeUntrusted(stageTitle, 120)}」：你刚改的例子，平台在现在的交付上跑了一遍，对不上。`,
  ...failures.slice(0, 4).map(item => `- ${sanitizeUntrusted(item.input ?? '', 200)}：期望「${sanitizeUntrusted(item.expect ?? '', 200)}」，实际「${sanitizeUntrusted(item.actual ?? '', 200)}」`),
  '交付从上次检查到现在没有动过。两种可能，只能选一条：',
  '1. 例子写错了（期望不是命令真正打出来的字）：调用 lodge_gate_amend_acceptance，把 expect 改成上面「实际」那一列，input 保持能原样重跑。',
  '2. 交付真的错了：调用 lodge_gate_submit_decision，decision 写 rework，reason 说清要改什么、怎么算做到。',
  '不要自己改文件，也不要让执行官猜你的期望。',
  INTERNAL_PROMPT_MARKER,
].join('\n')

// 检查全绿、契约例子没对上：两份证明在打架，平台不判谁错。
// 契约的主人是规划师：要么退回执行官（实现没做到），要么改掉例子（契约写错）。
export const exampleMismatchPrompt = ({ stageIndex, stageTitle, examples = [], reason = '' }) => [
  `第 ${stageIndex + 1} 步「${sanitizeUntrusted(stageTitle, 120)}」：平台把执行官交回的检查都跑绿了，但契约自己的例子没对上。`,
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
  '不要自己改文件，也不要自己验收。',
  INTERNAL_PROMPT_MARKER,
].join('\n')
