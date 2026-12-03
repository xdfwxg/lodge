// 聊天回复的等待器：回合事件到达就唤醒，不再每 750ms 回读历史。
// 只做“谁在等哪一位的下一次开口”，不判活；取消或监督面停下时统一唤醒为 null。
export const createTurnSignals = () => {
  const waiters = new Set()

  const settle = (waiter, value) => {
    waiters.delete(waiter)
    waiter.resolve(value)
  }

  return {
    wait({ match }) {
      let waiter = null
      const promise = new Promise(resolve => {
        waiter = { match, resolve }
        waiters.add(waiter)
      })
      return {
        promise,
        cancel: () => {
          if (waiter === null || !waiters.has(waiter)) return
          settle(waiter, null)
        },
      }
    },
    offer(message) {
      for (const waiter of [...waiters]) {
        if (waiter.match(message)) settle(waiter, message)
      }
    },
    // 这一位回合结束了、但没有可用的回复：等它的人要醒，并拿到 null（按“没回应”处理），
    // 不能挂着等一个不会再到的事件。
    end(memberId) {
      if (typeof memberId !== 'string' || memberId === '') return
      for (const waiter of [...waiters]) {
        if (waiter.match({ memberId })) settle(waiter, null)
      }
    },
    cancelAll() {
      for (const waiter of [...waiters]) settle(waiter, null)
    },
    size: () => waiters.size,
  }
}
