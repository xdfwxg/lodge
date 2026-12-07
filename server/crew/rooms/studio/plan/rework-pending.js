// 一条退回已经把返工排进队列时，规划师再开决策卡只会把房间停在卡上，
// 让已经授权的返工等一个人。返工是不是还在跑，只看房间事实：
// 这个阶段最后一条 rework 之后，有没有新的结果证据。
export const reworkPendingOf = ({ messages = [], stageIndex } = {}) => {
  if (!Number.isInteger(stageIndex) || stageIndex < 0) return false
  const relevant = (Array.isArray(messages) ? messages : [])
    .filter(message => (message.meta?.stage ?? 0) === stageIndex)
  const lastRework = [...relevant].reverse().find(message => message.kind === 'rework')
  if (lastRework === undefined) return false
  const after = relevant.filter(message => (message.seq ?? 0) > (lastRework.seq ?? 0))
  return !after.some(message => message.kind === 'evidence')
}
