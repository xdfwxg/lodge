import { STAGE_STATE } from '../../../../../shared/states.js'

// 一步跑得比预期久时，给一条人话事实；只报一次，不自动停，也不改判。
// 慢不是错误：人可以继续等、说一句换个做法，或自己点停止。
export const SLOW_STAGE_MS = 8 * 60_000
// 慢提示之后还有硬预算：到线就落一张超时卡，别等到评测/人从外部发现房间停了。
export const STAGE_BUDGET_MS = 20 * 60_000
// 最近还有工具活动的执行官算还在推进：慢线不打断它，只在真正停滞时才收成交回。
export const SLOW_STALE_MS = 3 * 60_000

const activeDeliverableOf = room => {
  const stages = Array.isArray(room?.stages) ? room.stages : []
  const index = stages.findIndex(stage => stage?.state === STAGE_STATE.active)
  if (index < 0) return null
  const stage = stages[index]
  if (stage?.kind !== 'deliverable') return null
  const startedAt = Number(stage.activatedAt)
  if (!Number.isFinite(startedAt) || startedAt <= 0) return null
  return { index, startedAt }
}

// 每拍先做这道便宜的判断：没到阈值就不读消息，慢的房间才去看有没有报过。
export const slowStageCandidateOf = (room, now = Date.now()) => {
  const active = activeDeliverableOf(room)
  if (active === null) return null
  const elapsedMs = now - active.startedAt
  return elapsedMs < SLOW_STAGE_MS ? null : { ...active, elapsedMs }
}

// 硬预算：到线就不再只是提示，调用方应落一张可见的停因卡。
export const stageBudgetExceededOf = (room, now = Date.now()) => {
  const active = activeDeliverableOf(room)
  if (active === null) return null
  const elapsedMs = now - active.startedAt
  return elapsedMs < STAGE_BUDGET_MS ? null : { ...active, elapsedMs }
}

// 同一步只报一次：消息里已经有这一轮（同一 activatedAt）的慢提示，就不再打扰。
export const slowStageOf = ({ room, messages = [], now = Date.now() }) => {
  const active = slowStageCandidateOf(room, now)
  if (active === null) return null
  const reported = (Array.isArray(messages) ? messages : []).some(message => (
    message?.meta?.slowStage === active.index && message?.meta?.slowFrom === active.startedAt
  ))
  return reported ? null : active
}

export const slowStageTextOf = elapsedMs => {
  const minutes = Math.max(1, Math.round(Number(elapsedMs) / 60_000))
  return `这一步已经用了 ${minutes} 分钟，比预期慢。可以继续等，或在输入条说一句换个做法；要停就点岛上的停止。`
}

// 有人正在跑而且还在推进：只提示，不打断它。
export const slowProgressingTextOf = elapsedMs => {
  const minutes = Math.max(1, Math.round(Number(elapsedMs) / 60_000))
  return `这一步已经用了 ${minutes} 分钟，执行官还在继续做，先不打断。可以继续等，或在输入条说一句换个做法；要停就点岛上的停止。`
}

// 真正停住没有进展的执行官：先让它把现在的产物交回，验收员有意见再返工。
export const slowSteeredTextOf = elapsedMs => {
  const minutes = Math.max(1, Math.round(Number(elapsedMs) / 60_000))
  return `这一步已经用了 ${minutes} 分钟，比预期慢。已经让执行官先把现在的产物交回；验收员有意见再改。要停就点岛上的停止。`
}
