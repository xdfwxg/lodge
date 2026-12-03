// 评测房的终态：只有这些房间可以归档、删除并收走工作树。
// 房间还在跑（active / paused，或 idle 但轮次没结束）时删工作树，房间既跑不完也恢复不了。
const FINISHED_ROUNDS = new Set(['completed', 'rejected', 'failed', 'stopped'])

export const terminalRoom = room => {
  if (room === null || room === undefined) return false
  const state = String(room.state ?? '')
  if (state === 'stopped') return true
  // idle 是“没人跑了”，但只有轮次也落了终态才算这间评测房做完。
  return state === 'idle' && FINISHED_ROUNDS.has(String(room.workRound?.status ?? ''))
}
