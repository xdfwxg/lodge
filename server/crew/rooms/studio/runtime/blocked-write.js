// 写停因只有一个出口：先按 block.js 建形状，再落 stage.blocked 事件。
// preserve 用来保留更具体的原因（补交没交回、结果没固定），不让通用停因盖掉它。
import { applyRoundEvents } from '../../../rounds/command.js'
import { blockedEventOf, blockedOf } from '../block.js'

export const markBlocked = ({
  store,
  roomId,
  emit = null,
  stage,
  reason,
  preserve = [],
  at = Date.now(),
  ...fields
} = {}) => {
  const current = store.readRoom?.(roomId)?.blocked ?? null
  if (current?.stage === stage && preserve.includes(current?.reason)) return null
  const blocked = blockedOf({ stage, reason, at, ...fields })
  const updated = applyRoundEvents({ store, roomId, events: [blockedEventOf({ ...blocked })] })
  if (updated !== null) emit?.('room', updated)
  return updated
}
