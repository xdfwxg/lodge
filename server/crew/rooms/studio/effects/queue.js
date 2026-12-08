// 工作室效果的唯一投递口：先写事实 + work_item，再尝试立刻执行一次。
// 立刻执行失败不影响事实和队列；调度器会按 lease/退避继续领。
export const queueStudioEffect = async ({
  store,
  live,
  roomId,
  roundId = null,
  actor = 'platform',
  kind,
  payload = {},
  dedupeKey = null,
  fallback = null,
} = {}) => {
  const queued = store.appendFacts?.({
    roomId,
    roundId,
    actor,
    effects: [{ kind, payload, dedupeKey }],
  })
  // 测试替身没有事实层/队列：保留直接执行，不让行为在单测里消失。
  if (queued === undefined || queued === null) {
    if (typeof fallback === 'function') await fallback()
    return { queued: false, handled: typeof fallback === 'function' }
  }
  const effect = queued.effects?.[0]
  // 同一个 dedupeKey 已经有一份在队列里（或已经做完）：不是“没有队列”，
  // 不能再走 fallback 当场派一次；否则去重的意义刚好被这一步抵消。
  if (effect === undefined) return { queued: true, handled: false }
  if (typeof live.handleWork !== 'function') {
    if (typeof fallback === 'function') await fallback()
    return { queued: true, handled: typeof fallback === 'function' }
  }
  // 乐观路径也要有租约：和调度器一样按 token 收口，崩溃后租约到期由队列接回。
  // 当场失败不算一次重试预算。
  const claimed = typeof store.claimWork === 'function'
    ? store.claimWork(roomId, {
      id: effect.id,
      countAttempt: false,
      now: Math.max(Date.now(), Number(effect.availableAt) || 0),
    })
    : null
  if (claimed === null || claimed === undefined) return { queued: true, handled: false }
  try {
    const handled = await live.handleWork(claimed)
    if (handled === true) {
      store.completeWork?.(claimed.id, { leaseToken: claimed.leaseToken })
      return { queued: true, handled: true }
    }
    store.deferWork?.(claimed.id, { availableAt: Date.now(), leaseToken: claimed.leaseToken })
    return { queued: true, handled: false }
  } catch (error) {
    // 当场失败就记一次失败；队列里还有它，调度器会重试。
    store.failWork?.(claimed.id, error?.message ?? error, { leaseToken: claimed.leaseToken })
    return { queued: true, handled: false, error }
  }
}
