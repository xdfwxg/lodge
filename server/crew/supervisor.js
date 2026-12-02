// 监督面：只读运行事实，自己的时钟，不 import 房间。
// 产出 nudge / pause 事实；动作由 worker 外的执行层接（resume 同一会话 / 停下并开人卡）。
//
// 活着的唯一判据是 heartbeat：模型请求在飞、工具在跑、有输出，都是活。
// 队列非空也不催：还在跑或排队，催只会给正在思考的回合再排一回合。
export const SUPERVISOR_WINDOW_MS = 120_000

const keyOf = (roomId, turnId) => `${roomId}:${turnId}`

// 心跳是不是“活着”：模型请求在飞、工具在跑、队列非空、最近有输出，任一成立。
export const heartbeatAlive = (heartbeat, at = Date.now(), windowMs = SUPERVISOR_WINDOW_MS) => {
  if (heartbeat === null || typeof heartbeat !== 'object') return false
  if (Number(heartbeat.remainingMs) <= 0) return false
  if (heartbeat.modelRequestOpen === true || heartbeat.toolRunning === true || Number(heartbeat.queue) > 0) return true
  const lastActivity = Math.max(
    Number(heartbeat.lastOutputAt ?? 0),
    Number(heartbeat.startedAt ?? 0),
  )
  return at - lastActivity < windowMs
}

export const createSupervisor = ({
  now = Date.now,
  windowMs = SUPERVISOR_WINDOW_MS,
  onFact = () => {},
} = {}) => {
  const runs = new Map()
  let timer = null

  const emit = (kind, run, extra = {}) => {
    onFact({
      kind,
      roomId: run.roomId,
      turnId: run.turnId,
      at: now(),
      ...extra,
    })
  }

  const observe = (roomId, event) => {
    const heartbeat = event?.heartbeat ?? event
    if (heartbeat === null || typeof heartbeat !== 'object') return
    const turnId = String(event?.turnId ?? heartbeat.turnId ?? '')
    if (roomId === '' || turnId === '') return
    const key = keyOf(roomId, turnId)
    const prior = runs.get(key)
    const at = now()
    const startedAt = Number(heartbeat.startedAt ?? prior?.startedAt ?? at)
    runs.set(key, {
      roomId,
      turnId,
      heartbeat: { ...heartbeat },
      startedAt,
      seenAt: at,
      nudgedAt: prior?.nudgedAt ?? null,
      pausedAt: prior?.pausedAt ?? null,
      expiredAt: prior?.expiredAt ?? null,
    })
    return heartbeatAlive(heartbeat, at, windowMs)
  }

  // 一轮判定：没有心跳窗口的活，催一次；再等一个窗口还没有，开人卡。
  const sweep = () => {
    const at = now()
    for (const run of runs.values()) {
      const heartbeat = run.heartbeat
      if (Number(heartbeat.remainingMs) <= 0) {
        if (run.expiredAt === null) {
          run.expiredAt = at
          emit('expired', run, { remainingMs: heartbeat.remainingMs })
        }
        continue
      }
      const lastOutput = Number(heartbeat.lastOutputAt ?? 0)
      const lastActivity = Math.max(lastOutput, run.startedAt)
      const idleFor = at - lastActivity
      if (heartbeatAlive(heartbeat, at, windowMs)) {
        run.nudgedAt = null
        run.pausedAt = null
        continue
      }
      if (run.pausedAt !== null) continue
      if (run.nudgedAt === null) {
        run.nudgedAt = at
        emit('nudge', run, { idleFor })
        continue
      }
      if (at - run.nudgedAt >= windowMs) {
        run.pausedAt = at
        emit('pause', run, { idleFor, nudgedAt: run.nudgedAt })
      }
    }
  }

  const start = () => {
    if (timer !== null) return
    timer = setInterval(sweep, Math.max(1_000, Math.floor(windowMs / 2)))
    timer.unref?.()
  }

  const stop = () => {
    if (timer === null) return
    clearInterval(timer)
    timer = null
  }

  const forget = roomId => {
    for (const [key, run] of runs) {
      if (run.roomId === roomId) runs.delete(key)
    }
  }

  return { observe, sweep, start, stop, forget, size: () => runs.size }
}
