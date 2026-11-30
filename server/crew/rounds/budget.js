import { PAUSE_REASON, ROOM_STATE } from '../../../shared/states.js'

// 额度用完只有一种收场：房间停成“额度”暂停，留一条系统消息，让灵动岛、侧栏和输入框说同一句话。
// 工作室开阶段、聊天开下一轮、用户再发一句，都从这里停；各写一份，界面就会一半说停、一半还在花钱。
export const BUDGET_SPENT = '这一轮的额度用完了；先停下，等你决定要不要继续。'

// 人点“继续”就是决定再花一轮：上限加一份同样多。不加，点完下一句话会立刻又停，等于点不动。
export const nextBudgetTokens = budgetTokens => {
  const cap = Number(budgetTokens)
  return Number.isFinite(cap) && cap > 0 ? cap * 2 : null
}

// 返回是否这次真的停下了；已经停过就只认第一次，不重复写消息。
export const pauseForBudget = ({ store, emit, roomId, event = 'round.budget_exceeded', detail = {} }) => {
  const paused = store.updateRoom(roomId, current => {
    if (current.state === ROOM_STATE.paused && current.pauseReason === PAUSE_REASON.budget) return null
    if (current.state !== ROOM_STATE.active) return null
    current.state = ROOM_STATE.paused
    current.pauseReason = PAUSE_REASON.budget
    current.idle = false
    return { events: [{ type: 'room.paused', payload: { reason: 'budget' } }] }
  })
  if (paused === null) return false
  store.appendMessage(roomId, { kind: 'system', text: BUDGET_SPENT })
  store.appendEvent?.(roomId, event, detail)
  emit?.('room', paused)
  return true
}
