// 被写边界停下的人，重派时要看到“改了什么、下一回合怎么改”。
// 只在回合中被边界停下的那一拍用；交回时的退回有自己的文案。
import { BLOCKED_REASON } from './states.js'

export const boundaryRetryNoteOf = blocked => {
  if (blocked?.reason !== BLOCKED_REASON.boundary || blocked.source !== 'turn') return ''
  const files = (Array.isArray(blocked.files) ? blocked.files : []).filter(Boolean).slice(0, 5)
  if (files.length === 0) return ''
  return `上一回合改了工作包之外的文件被停下：${files.join('、')}。这一回合只写工作包里的文件；要改它们，先用 request_scope 申请，申请不到就写进交回摘要，让规划师另外安排。`
}
