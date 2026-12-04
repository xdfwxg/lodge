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
  const effect = queued?.effects?.[0]
  // 测试替身没有事实层/队列：保留直接执行，不让行为在单测里消失。
  if (effect === undefined) {
    if (typeof fallback === 'function') await fallback()
    return { queued: false, handled: typeof fallback === 'function' }
  }
  if (typeof live.handleWork !== 'function') {
    if (typeof fallback === 'function') await fallback()
    return { queued: true, handled: typeof fallback === 'function' }
  }
  try {
    const handled = await live.handleWork(effect)
    if (handled === true) {
      store.completeWork?.(effect.id)
      return { queued: true, handled: true }
    }
    return { queued: true, handled: false }
  } catch (error) {
    // 当场失败就记一次失败；队列里还有它，调度器会重试。
    store.failWork?.(effect.id, error?.message ?? error)
    return { queued: true, handled: false, error }
  }
}
