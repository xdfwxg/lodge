import { INTERNAL_PROMPT_MARKER } from '../../../internal-prompts.js'
import { sanitizeUntrusted } from '../../../../../shared/untrusted-text.js'

// 契约缺陷退回规划师的唯一话术：哪一步、哪些要求没被盯住、改完平台做什么。
// 覆盖缺口是“判据没盯住要求”，不是实现写错：规划师决定这条要求由检查证明，还是交给人判。
export const amendAcceptancePrompt = ({
  stageIndex,
  stageTitle,
  gaps = [],
  recovery = '改完平台会重新复核；改成要检查证明的，平台会先退回执行官补命令',
}) => [
  `第 ${stageIndex + 1} 步「${sanitizeUntrusted(stageTitle, 120)}」被退回，但问题不在交付，在契约的验收方式。`,
  ...(Array.isArray(gaps) && gaps.length > 0
    ? [
      '覆盖缺口：',
      ...gaps.map(gap => `- [${sanitizeUntrusted(gap.clauseId ?? '', 40)}] ${sanitizeUntrusted(gap.why ?? '', 300)}`),
    ]
    : []),
  '你是规划师：改这一条要求的验收方式，不要让人重做已经做对的东西。',
  '调用 lodge_gate_amend_acceptance（基座可能显示为 mcp__lodge_gate__amend_acceptance），outcomeId 填方括号里的 id：',
  '- 能亲眼看到的：kind="evidence"，同时给一组 examples（每项 input 和 expect；一条正常路径、几条边界，input 写用户会做的操作或在哪看，expect 写应当看到的结果；例子是期望不是命令，平台不执行它，验收员对照执行官交回的实际输出判）；',
  '- 只能人判断的：kind="judgment"，why 一句话说清为什么机器判不了。',
  `${recovery}；不要改文件，不要 @ 任何人。`,
  INTERNAL_PROMPT_MARKER,
].join('\n')
