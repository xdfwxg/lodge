import { stopForContractBudget, stopForReworkBudget } from '../rework-budget.js'

// 预算用完：这一步当场停下问人，不再多绕一圈规划师。
export const runStopHuman = (ctx, route) => {
  const { store, roomId, pending } = ctx
  return route === 'stop-rework-budget'
    ? stopForReworkBudget({ store, roomId, stage: pending.stage, emit: ctx.emit })
    : stopForContractBudget({ store, roomId, stage: pending.stage, emit: ctx.emit })
}
