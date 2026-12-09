// 轮次命令层：调用方只交“发生了什么”，状态由纯 reducer 算，快照和事件同事务落库。
// 所有入口只发语义事件；旧日志里的字段补丁由 reducer 继续认。
import { ROUND_FIELDS } from '../../../shared/work-round.js'
import { reduceRound } from '../../../shared/round-reducer.js'
import { eventInfoOf, eventKindOf, ownerEventsOf } from '../../../shared/round-events.js'

const stateOf = view => {
  const state = {}
  for (const field of ROUND_FIELDS) state[field] = view?.[field]
  return state
}

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right)

// 语义事件路径：变化的轮次字段必须由本次事件的所有者声明，不能靠“视图里恰好改了”。
const assertDeclared = (before, after, events, fields) => {
  const list = Array.isArray(events) ? events : []
  const emitted = new Set(list.map(event => event?.type))
  // 过渡期的字段补丁已经声明了 ROUND_FIELDS；它不覆盖生命周期字段。
  const legacy = list.some(event => eventKindOf(event?.type) === 'legacy')
  for (const field of fields) {
    if (same(before[field], after[field])) continue
    const owners = ownerEventsOf(field)
    if (owners.length > 0 && owners.some(type => emitted.has(type))) continue
    if (legacy && ROUND_FIELDS.includes(field)) continue
    throw new Error(`轮次字段 ${field} 变了，但没有对应事件：${[...emitted].join('、')}`)
  }
}

export const applyRoundEvents = ({ store, roomId, events, touch = true } = {}) => {
  if (!Array.isArray(events) || events.length === 0) return null
  // 生命周期由 store 的事务写快照+事件；命令层拒绝，避免 status 这类字段被半应用。
  const lifecycle = events.find(event => eventInfoOf(event?.type)?.storeOnly === true)
  if (lifecycle !== undefined) throw new Error(`生命周期事件由 store 写，不能走 applyRoundEvents：${lifecycle.type}`)
  if (typeof store?.updateRound !== 'function') return null
  return store.updateRound(roomId, view => {
    const before = stateOf(view)
    let state = before
    for (const event of events) state = reduceRound(state, event)
    let changed = false
    for (const field of ROUND_FIELDS) {
      if (JSON.stringify(state[field]) !== JSON.stringify(view[field])) {
        view[field] = state[field]
        changed = true
      }
    }
    // 纯状态事件没有改变任何字段就是一次空写：回滚，不留下重复的问题卡/等待。
    // 只记录/投影的事件即使不改状态也照常落日志。
    if (!changed && events.every(event => eventKindOf(event?.type) === 'reduced')) return null
    assertDeclared(before, state, events, ROUND_FIELDS)
    return { events }
  }, { touch })
}
