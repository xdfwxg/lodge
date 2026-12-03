// 监督面：只读运行事实，自己的时钟，不 import 房间。
// 产出 nudge / pause 事实；动作由 worker 外的执行层接（resume 同一会话 / 停下并开人卡）。
//
// 活着的唯一判据是 heartbeat：模型请求在飞、工具在跑、有输出，都是活。
// 排队是房间的事实，不是活着的证据：当前回合卡住时，排队的活也轮不到。
export const SUPERVISOR_WINDOW_MS = 120_000

const keyOf = (roomId, turnId) => `${roomId}:${turnId}`
const expectKeyOf = (roomId, memberId) => `${roomId}:expect:${memberId}`

// 心跳是不是“活着”：模型请求在飞、工具在跑、最近有输出，任一成立。
export const heartbeatAlive = (heartbeat, at = Date.now(), windowMs = SUPERVISOR_WINDOW_MS) => {
  if (heartbeat === null || typeof heartbeat !== 'object') return false
  if (Number(heartbeat.remainingMs) <= 0) return false
  if (heartbeat.modelRequestOpen === true || heartbeat.toolRunning === true) return true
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
  // 派出去的活如果基座根本没起回合，就没有心跳可看：单独记一笔“等这一位开工”。
  const expectations = new Map()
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

  // 一次派工送出后，预期这一位会起一个回合；真起了就销账，没起就由 sweep 交出来。
  const expectDispatch = ({ roomId, memberId, assignmentId = '', kind = 'member', sentAt = now() } = {}) => {
    if (typeof roomId !== 'string' || roomId === '' || typeof memberId !== 'string' || memberId === '') return
    expectations.set(expectKeyOf(roomId, memberId), {
      roomId,
      memberId,
      assignmentId,
      kind,
      sentAt: Number(sentAt) || now(),
      firedAt: null,
    })
  }

  // 回合真的起来了（哪怕短到没有心跳）：按成员销账，不等心跳节奏。
  // startedAt 是回合的开始时刻：重放的历史回合不能替新派工销账（同 observe 的守卫）。
  const settle = ({ roomId, memberId, startedAt = null } = {}) => {
    if (typeof roomId !== 'string' || roomId === '' || typeof memberId !== 'string' || memberId === '') return
    const key = expectKeyOf(roomId, memberId)
    const expected = expectations.get(key)
    if (
      expected !== undefined &&
      Number.isFinite(startedAt) &&
      startedAt + 5000 < expected.sentAt
    ) return
    expectations.delete(key)
  }

  const observe = (roomId, event) => {
    const heartbeat = event?.heartbeat ?? event
    if (heartbeat === null || typeof heartbeat !== 'object') return
    const turnId = String(event?.turnId ?? heartbeat.turnId ?? '')
    if (roomId === '' || turnId === '') return
    const memberId = typeof event?.memberId === 'string' ? event.memberId : ''
    if (memberId !== '') {
      const expectedKey = expectKeyOf(roomId, memberId)
      const expected = expectations.get(expectedKey)
      if (expected !== undefined) {
        const startedAt = Number(heartbeat.startedAt ?? 0)
        // 旧回合的心跳不能替新派工销账：只有派工之后开跑的回合才算。
        if (!Number.isFinite(startedAt) || startedAt === 0 || startedAt + 5000 >= expected.sentAt) {
          expectations.delete(expectedKey)
        }
      }
    }
    // 聊天室同一刻只点一个人：群线程的任意心跳都说明这次送出已经开跑，按房间销 chat 预期。
    // 成员线程的心跳带成员身份，走上面的按成员销账；没有身份的心跳不替任何 member 预期销账。
    if (event?.chat === true) {
      for (const [key, expected] of expectations) {
        if (expected.roomId === roomId && expected.kind === 'chat') expectations.delete(key)
      }
    }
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
    // 派工没有回合：没有心跳可以等，等满一个窗口就交出一条事实。
    for (const expectation of expectations.values()) {
      if (expectation.firedAt !== null) continue
      const idleFor = at - expectation.sentAt
      if (idleFor < windowMs) continue
      expectation.firedAt = at
      emit('dispatch-missing', { roomId: expectation.roomId, turnId: '' }, {
        idleFor,
        memberId: expectation.memberId,
        assignmentId: expectation.assignmentId,
      })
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
    for (const [key, expected] of expectations) {
      if (expected.roomId === roomId) expectations.delete(key)
    }
  }

  return {
    observe,
    expectDispatch,
    settle,
    sweep,
    start,
    stop,
    forget,
    size: () => runs.size,
    pendingExpectations: () => expectations.size,
  }
}
