import { normalizeCrewProposal } from '../../../../shared/crew-proposal.js'

// 方案提交：纯形状与契约校验当场拒绝，模型、厂商和落包由平台异步校验。
export const submitPlan = ({ args }) => {
  const plan = args?.plan
  const crew = args?.crew
  if (plan === null || typeof plan !== 'object' || !Array.isArray(plan?.stages) || plan.stages.length === 0) {
    return { ok: false, text: '缺少 plan.stages：至少写一个阶段。' }
  }
  if (!Array.isArray(crew?.executors) || crew.executors.length === 0) {
    return { ok: false, text: '缺少 crew.executors：至少写一位执行官。' }
  }
  const normalized = normalizeCrewProposal(args)
  if (normalized.error !== undefined) return { ok: false, text: normalized.error }
  return { ok: true, text: '方案和队伍已提交，等平台校验。', structured: { ok: true, kind: 'plan' } }
}
