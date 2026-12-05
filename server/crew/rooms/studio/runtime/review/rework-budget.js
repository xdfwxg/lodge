// 一步最多退回三次。到线就停下来问人，不再让同一件事在平台和成员之间打转。
// 退回的写法只有一处：这第三种出口和“重做”一样必须写进时间线，人能看见为什么停。
import { MAX_STAGE_REWORKS } from '../../delivery/relay.js'
import { applyRoundChange } from '../../../../rounds/command.js'

// 上限只有一处：重做预算在 relay.js 定义，这里只读它。
const REWORK_LIMIT = MAX_STAGE_REWORKS

const reworkCountOf = (messages, stage) => (Array.isArray(messages) ? messages : [])
  .filter(message => message?.kind === 'rework' && (message.meta?.stage ?? 0) === stage)
  .length

export const stopForReworkBudget = ({ store, roomId, stage, emit = null }) => {
  const text = `这一步已经退回 ${REWORK_LIMIT} 次了：让成员继续改、换个更简单的做法，或者停下。`
  store.appendMessage(roomId, {
    kind: 'system',
    text,
    meta: { kind: 'rework_budget', stage },
  })
  const stopped = applyRoundChange(store, roomId, current => {
    if (typeof current.openQuestion === 'string' && current.openQuestion.trim() !== '') return null
    current.openQuestion = text
    current.blocked = { stage, reason: 'rework-budget', at: Date.now() }
    return { events: [{ type: 'question.asked', payload: { text } }] }
  })
  if (stopped !== null) emit?.('room', stopped)
  return true
}
