// 持久 timer → 每房 inbox → 每房单 worker。审批超时走这条路，进程重启后不会丢。
import { deadLetterOf } from '../dead-letter.js'
import { systemNotice } from '../notices.js'

export const createRoomScheduler = ({ store, live, intervalMs = 1000, now = Date.now }) => {
  let timer = null
  let started = false
  const running = new Set()

  // 调度器只负责到点和租约；具体做什么由房型的工作处理器决定。
  const handle = async event => {
    const handled = await live.handleWork?.(event)
    if (handled !== true) throw new Error(`没有房型处理这个后台动作：${event.kind}`)
  }

  // 死信只说人需要知道的那一句：哪件事、给谁、为什么没成。事实留在事件里，排查时再看。
  const reportDead = (roomId, item) => {
    try {
      const notice = deadLetterOf({
        store,
        roomId,
        kind: item.kind,
        payload: item.payload,
        lastError: item.lastError,
        attempts: item.attempts,
      })
      // 死信是“等你处理”，必须进主时间线；kind 保持 notice，机器事实另放。
      const { kind: _kind, ...facts } = notice.meta
      systemNotice({
        store,
        roomId,
        text: notice.text,
        show: true,
        meta: { deadLetter: true, ...facts },
      })
      store.appendEvent?.(roomId, 'work.dead', {
        workId: item.id ?? '',
        kind: notice.meta.workKind,
        target: notice.meta.target,
        lastError: notice.meta.lastError,
      })
    } catch {}
  }

  const run = async event => {
    try {
      await handle(event)
      store.completeWork(event.id, { leaseToken: event.leaseToken })
    } catch (error) {
      // 处理器把到点时间推后了（例如成员还在跑）：不是失败，也不算一次尝试。
      if (error?.deferred === true) return
      const failed = store.failWork(event.id, error?.message ?? error, { leaseToken: event.leaseToken })
      if (failed?.dead === true) {
        reportDead(event.roomId, {
          id: event.id,
          kind: event.kind,
          payload: event.payload,
          lastError: error?.message ?? String(error),
          attempts: failed.attempts,
        })
      }
    } finally {
      running.delete(event.roomId)
    }
  }

  const tick = async () => {
    const reclaimed = store.reclaimWork?.({ now: now() })
    for (const item of reclaimed?.dead ?? []) {
      reportDead(item.room_id, {
        id: item.id,
        kind: item.kind,
        payload: item.payload,
        lastError: item.last_error,
        attempts: item.attempts,
      })
    }
    const tasks = []
    for (const room of store.readRooms()) {
      if (running.has(room.id)) continue
      // 先占住这一间房，再做任何 await：两拍 tick 交错时，同一间房也只能有一个 worker。
      running.add(room.id)
      try {
        // 空转只报事实：有 open 义务、有人在等、或者刚写过都不算。
        await live.checkIdle?.(room)
        const event = store.claimWork(room.id, { now: now() })
        if (event === null) {
          running.delete(room.id)
          continue
        }
        tasks.push(run(event))
      } catch {
        running.delete(room.id)
      }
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
