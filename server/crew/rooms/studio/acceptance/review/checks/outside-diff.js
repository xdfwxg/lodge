import { INTERNAL_PROMPT_MARKER } from '../../../../../internal-prompts.js'
import { passNeedsOutsideDiff } from '../../../../../../../shared/judgment.js'

// PASS 必须带一条“diff 之外最值得担心的风险”。判定工具在入口校验它；
// 文本兜底以前绕过了这条，同一个判定换个通道就能少一项。这里用同一份校验补上。
export const outsideDiffCheck = ({ pending, judgment }) => {
  if (judgment === null || judgment === undefined) return null
  if (judgment.type !== 'verdict' || judgment.decision !== 'pass') return null
  if (!passNeedsOutsideDiff(judgment)) return null
  void pending
  return {
    flag: 'outsideDiffNudged',
    nudge: [
      '判通过要写一条 diff 之外最值得担心的风险；没有就写「无」。',
      '把判定 JSON 里的 outsideDiff 补上再交一次。',
      INTERNAL_PROMPT_MARKER,
    ].join('\n'),
    expire: '判定没有写 diff 之外的风险，这一轮仍未通过。',
  }
}
