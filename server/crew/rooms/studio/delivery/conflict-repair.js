import { sanitizeUntrusted } from '../../../../../shared/untrusted-text.js'

// 合并撞车先派给执行官自己解决；连续几次解决不了才交给人做选择。
export const CONFLICT_REPAIR_LIMIT = 2

// 修复回合的提示词：只给怎么在自己副本里看到两边的改动，不把平台内部路径和策略塞给模型。
export const conflictRepairPrompt = ({ room, stage, stageIndex, conflict }) => {
  const files = (Array.isArray(conflict?.files) ? conflict.files : [])
    .slice(0, 12)
    .map(file => sanitizeUntrusted(file, 200))
  const branch = sanitizeUntrusted(room?.primaryBranch ?? '', 200)
  const title = sanitizeUntrusted(stage?.title ?? room?.goal ?? '', 200)
  return [
    `第 ${stageIndex + 1} 步「${title}」合并时撞了冲突，需要你在自己的工作副本里解决。`,
    `冲突文件：${files.length > 0 ? files.join('、') : '（没有列出文件名）'}`,
    branch === '' ? '' : `房间的集成分支是 ${branch}：在你的副本里执行 git merge --no-edit ${branch}，把冲突解开。`,
    '两边都是真实需求时就都保住；只能二选一时按这一步的交付物取舍，并在回复里说清选了哪边、为什么。',
    '解完跑一遍这一步的检查，git add -A && git commit，然后用一句话回复结果。',
    '不要改与冲突无关的文件。',
  ].filter(Boolean).join('\n')
}
