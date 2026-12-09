// 催补交只有一个入口：先落一次性的房间事实，再投递；没送到就撤回。
// 补交回合的命运（是否收下、是否交回、没交回怎么亮卡）都从这里读写同一份事实，
// 入口不再各自写 supplement，也不再靠消息时间猜。
import { applyRoundEvents } from '../../../../rounds/command.js'

export const requestProofSupplement = async ({
  store,
  roomId,
  stageIndex,
  targets = [],
  text = '',
  send,
  now = Date.now(),
} = {}) => {
  const list = [...new Set((Array.isArray(targets) ? targets : []).filter(id => typeof id === 'string' && id !== ''))]
  if (list.length === 0 || typeof send !== 'function') return { delivered: 0, targets: [] }
  // 先写事实再发：执行官可能几秒内就开回合，不能等所有投递返回才落标记。
  applyRoundEvents({
    store,
    roomId,
    events: [{ type: 'supplement.requested', payload: { supplement: { stage: stageIndex, targets: list, at: now } } }],
  })
  const delivered = []
  for (const target of list) {
    try {
      await Promise.resolve(send(target, text))
      delivered.push(target)
    } catch {
      // 送不到就不算这次补交；最后按实际送达的成员收窄。
    }
  }
  {
    const current = store.readRoom?.(roomId)
    if (current?.supplement?.stage === stageIndex && current.supplement?.at === now) {
      applyRoundEvents({
        store,
        roomId,
        events: delivered.length === 0
          ? [{ type: 'supplement.consumed', payload: { stage: stageIndex } }]
          : [{ type: 'supplement.requested', payload: { supplement: { stage: stageIndex, targets: delivered, at: now } } }],
      })
    }
  }
  return { delivered: delivered.length, targets: delivered }
}

// 这一回合是不是平台要的那次补交：只认同一阶段、被催的成员、且回合在催之后开始。
export const supplementRequestOf = ({ room, stageIndex, memberId, startedAt = null } = {}) => {
  const request = room?.supplement ?? null
  if (request === null || request.stage !== stageIndex) return false
  if (Array.isArray(request.targets) && !request.targets.includes(memberId)) return false
  if (Number.isFinite(startedAt) && Number.isFinite(request.at) && startedAt < request.at - 5_000) return false
  return true
}

// 补交机会只给一次：回合被收下后清掉，无论是否交回。
export const consumeSupplement = ({ store, roomId, stageIndex }) => {
  applyRoundEvents({
    store,
    roomId,
    events: [{ type: 'supplement.consumed', payload: { stage: stageIndex } }],
  })
}
