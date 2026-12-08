import { CHAT_PHASE, CHAT_STATUS, OPEN_ROUND_STATUSES, PAUSE_REASON, PLANNER_DECISION_KIND, ROOM_STATE, ROOM_STATUS, ROUND_STATUS, STAGE_STATUS } from './states.js'

// 房间状态和轮次状态是两层事实；界面不再用一个 complete 同时表示两者。
export const roomStatusOf = room => {
  if (room?.archivedAt) return ROOM_STATUS.archived
  if (room?.state === ROOM_STATE.paused) return ROOM_STATUS.paused
  if (room?.state === ROOM_STATE.stopped) return ROOM_STATUS.stopped
  if (room?.state === ROOM_STATE.active || (typeof room?.activeRoundId === 'string' && room.activeRoundId !== '')) return ROOM_STATUS.active
  return ROOM_STATUS.idle
}

// 输入框能不能说话：房间停了、或者不是人自己按的暂停，都不能说。
// 人自己按的暂停不是锁——想说“继续”，直接在输入框里说。
export const inputLocked = room => {
  if (room?.state === ROOM_STATE.stopped) return true
  return room?.state === ROOM_STATE.paused && room?.pauseReason !== PAUSE_REASON.user
}

// “这一轮是不是在跑”只有一处判断：停止键、岛的动画、行内状态都读它。
// 工作室读 workState：有人真在跑，或者一件派出去的活还在等；卡住、等人、丢掉的派工都不算在动。
// 聊天室读自己的轮次阶段。房间已经暂停/停止就不算，哪怕上一拍的信号还没清干净。
export const roomBusy = room => {
  if (roomStatusOf(room) !== ROOM_STATUS.active) return false
  if (room?.roomType === 'studio' && room?.workState !== undefined && room?.workState !== null) {
    const phase = room.workState.phase
    const waiting = room.workState.waitingOn?.kind
    if (phase === 'acting') return true
    if (phase === 'waiting' && (waiting === 'worker' || (waiting === 'verifier' && room.workState.waitingOn?.reason === 'review-requested'))) return true
    return (Array.isArray(room?.turnQueue) ? room.turnQueue : []).some(item => item?.state === 'queued')
  }
  if (Array.isArray(room?.busyMembers) && room.busyMembers.length > 0) return true
  if ((Array.isArray(room?.turnQueue) ? room.turnQueue : []).some(item => item?.state === 'queued')) return true
  return ['selecting', 'running', 'summarizing', 'thinking'].includes(chatStatusOf(room))
}

export const roundStatusOf = value => value?.workRound?.status ?? value?.status ?? null

export const roundOpen = value => OPEN_ROUND_STATUSES.has(roundStatusOf(value))

// 归档的前置：正在跑的房不能归档。聊天室看讨论是否在跑，工作室看 active 且这一轮是否还开着。
// 暂停、停止、空闲的房间可以归档；归档动作会把还挂着的一轮正式停掉，不留下 active 的 workRound。
export const roomArchivableNow = room => {
  if (room?.archivedAt) return true
  if (room?.roomType === 'chat' || room?.chat !== undefined) {
    // 聊天室和停止键读同一份“是否在动”：选人、思考、讨论、总结、排队都算运行。
    return !roomBusy(room)
  }
  return room?.state !== ROOM_STATE.active || !roundOpen(room)
}

// “现在就是已交付”：房间已经空下来，且最近一轮完成。
// 新一轮在跑时，上一轮的完成只是历史，不是当前状态。
export const idleDelivered = room => {
  if (roomStatusOf(room) !== 'idle') return false
  const status = roundStatusOf(room) ?? (Array.isArray(room?.rounds) && room.rounds.length > 0 ? room.rounds.at(-1)?.status : null)
  return status === ROUND_STATUS.completed
}

// 工作室“这一步现在算什么”：阶段状态加房间上的阻塞和人要处理的事，一次算清。
export const stageStatusOf = (room, index) => {
  const stage = room?.stages?.[index]
  if (stage === undefined) return null
  if (stage.state === STAGE_STATUS.passed) return STAGE_STATUS.passed
  if (stage.state === STAGE_STATUS.pending) return STAGE_STATUS.pending
  if (room?.mergeConflict?.stage === index) return STAGE_STATUS.blocked
  if (room?.blocked?.stage === index) return STAGE_STATUS.blocked
  if (typeof room?.openQuestion === 'string' && room.openQuestion.trim() !== '') return STAGE_STATUS.waiting
  if (room?.lastPlannerDecision?.stage === index && room.lastPlannerDecision.kind === PLANNER_DECISION_KIND.human) return STAGE_STATUS.waiting
  return STAGE_STATUS.active
}

// 聊天室只有两种交互模式：开放聊天，或一个临时讨论轮。
export const chatModeOf = room => (
  room?.chat?.phase === CHAT_PHASE.discussing || room?.chat?.phase === CHAT_PHASE.summarizing
    ? 'round'
    : 'open'
)

// 工作室的一轮是否已经走完所有阶段；聊天室也有只读阶段，所以只按阶段事实判断。
export const stagesCompletedOf = room => {
  const stages = Array.isArray(room?.stages) ? room.stages : []
  return stages.length > 0 && stages.every(stage => stage.state === STAGE_STATUS.passed)
}

// 聊天有没有真正开始：运行标志、总结/收尾阶段，或已经有人说了一句。
export const chatStartedOf = (room, messages = room?.messages) => {
  const chat = room?.chat ?? {}
  if (chat.selecting === true || chat.running === true || chat.hostThinking === true) return true
  if (chat.phase === CHAT_PHASE.summarizing || chat.phase === CHAT_PHASE.concluded) return true
  return (Array.isArray(messages) ? messages : []).some(message => (
    message.kind === 'chat' && message.authorId !== 'lodge' && message.authorId !== 'system'
  ))
}

// 聊天室“现在在做什么”：先把房间暂停/停止、讨论、总结、收尾合成一个词。
export const chatStatusOf = (room, messages = room?.messages) => {
  if (room?.archivedAt) return CHAT_STATUS.archived
  if (room?.state === ROOM_STATE.paused) return CHAT_STATUS.paused
  if (room?.state === ROOM_STATE.stopped) return CHAT_STATUS.stopped
  // 连接断了就没有人在聊：上一拍的 running 标记还没清也不能说“正在聊”。
  if (typeof room?.connectionError === 'string' && room.connectionError !== '') return CHAT_STATUS.paused
  const chat = room?.chat ?? {}
  if (chat.phase === CHAT_STATUS.summarizing) return CHAT_STATUS.summarizing
  if (chat.phase === CHAT_STATUS.concluded) return CHAT_STATUS.concluded
  if (chat.selecting === true) return CHAT_STATUS.selecting
  if (chat.hostThinking === true) return CHAT_STATUS.thinking
  if (chat.running === true) return CHAT_STATUS.running
  // 停下/出错后这一轮没有结论，但也没结束；界面要能看见并继续，不能装成还在聊。
  if (chat.interrupted === true) return CHAT_STATUS.paused
  return chatStartedOf(room, messages) ? CHAT_STATUS.discussing : CHAT_STATUS.idle
}
