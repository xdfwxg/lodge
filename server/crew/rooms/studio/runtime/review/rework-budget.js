import { blockedEventOf, blockedOf } from '../../block.js'
// 一步最多退回三次；契约缺口也最多交给规划师改三次。到线就停下来问人，
// 不再让同一件事在平台和成员之间打转。停的写法只有一处：这个出口和“重做”
// 一样必须写进时间线，人能看见为什么停。
import { MAX_STAGE_CONTRACT_RELAYS, MAX_STAGE_REWORKS } from '../../delivery/relay.js'
import { applyRoundChange } from '../../../../rounds/command.js'

// 上限只有一处：预算在 relay.js 定义，这里只读它。
const REWORK_LIMIT = MAX_STAGE_REWORKS
const CONTRACT_LIMIT = MAX_STAGE_CONTRACT_RELAYS

const stopWithQuestion = ({ store, roomId, stage, emit, reason, metaKind, text }) => {
  const stopped = applyRoundChange(store, roomId, current => {
    if (typeof current.openQuestion === 'string' && current.openQuestion.trim() !== '') return null
    current.openQuestion = text
    current.blocked = blockedOf({ stage, reason, at: Date.now() })
    return { events: [{ type: 'question.asked', payload: { text } }] }
  })
  if (stopped !== null) {
    store.appendMessage(roomId, { kind: 'system', text, meta: { kind: metaKind, stage } })
    emit?.('room', stopped)
  }
  return true
}

export const stopForReworkBudget = ({ store, roomId, stage, emit = null }) => stopWithQuestion({
  store,
  roomId,
  stage,
  emit,
  reason: 'rework-budget',
  metaKind: 'rework_budget',
  text: `这一步已经退回 ${REWORK_LIMIT} 次了：让成员继续改、换个更简单的做法，或者停下。`,
})

// 同一阶段“交给规划师改契约”的次数：只数覆盖缺口交接。
// 只看房间事件，不另存计数器；重启后照样数得对。
export const contractRelaysUsedOf = ({ events = [], stage } = {}) => (Array.isArray(events) ? events : [])
  .filter(event => (
    event?.type === 'review.contract_gap_routed' &&
    (event?.payload?.stage ?? 0) === stage
  ))
  .length

export const stopForContractBudget = ({ store, roomId, stage, emit = null }) => stopWithQuestion({
  store,
  roomId,
  stage,
  emit,
  reason: 'contract-budget',
  metaKind: 'contract_budget',
  text: `验收要求和交付已经对不上 ${CONTRACT_LIMIT} 次，规划师也改过 ${CONTRACT_LIMIT} 版验收要求：换一种验收方式，或者退回重做这一步。`,
})
