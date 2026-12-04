// 持久 timer → 每房 inbox → 每房单 worker。审批超时走这条路，进程重启后不会丢。
export const createRoomScheduler = ({ store, live, intervalMs = 1000, now = Date.now }) => {
  let timer = null
  let started = false
  const running = new Set()

  // 调度器只负责到点和租约；具体做什么由房型的工作处理器决定。
  const handle = async event => {
    const handled = await live.handleWork?.(event)
    if (handled !== true) throw new Error(`没有房型处理这个后台动作：${event.kind}`)
  }

  const run = async event => {
    try {
      await handle(event)
      store.completeWork(event.id)
    } catch (error) {
      // 处理器把到点时间推后了（例如成员还在跑）：不是失败，也不算一次尝试。
      if (error?.deferred === true) return
      const failed = store.failWork(event.id, error?.message ?? error)
      if (failed?.dead === true) {
        try {
          store.appendMessage?.(event.roomId, {
            kind: 'system',
            text: '有一个后台动作重试多次没成功；待处理。',
          })
        } catch {}
      }
    } finally {
      running.delete(event.roomId)
    }
  }

  const tick = async () => {
    const reclaimed = store.reclaimWork?.({ now: now() })
    for (const item of reclaimed?.dead ?? []) {
      try {
        store.appendMessage?.(item.room_id, {
          kind: 'system',
          text: '有一个后台动作重试多次没成功；待处理。',
        })
      } catch {}
    }
    const tasks = []
    for (const room of store.readRooms()) {
      if (running.has(room.id)) continue
      // 空转只报事实：有 open 义务、有人在等、或者刚写过都不算。
      try { await live.checkIdle?.(room) } catch {}
      const event = store.claimWork(room.id, { now: now() })
      if (event === null) continue
      // 先占住这一间房，再并发跑；慢聊天不会挡住别的房间。
      running.add(room.id)
      tasks.push(run(event))
    }
    await Promise.all(tasks)
  }

  return {
    tick,
    start: () => {
      if (started) return
      started = true
      timer = setInterval(() => { void tick() }, intervalMs)
      timer.unref?.()
    },
    stop: () => {
      if (timer === null) return
      clearInterval(timer)
      timer = null
    },
  }
}
