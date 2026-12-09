// 房间停在“等你回答”：openQuestion、planBlock 和 question.asked 只从这里写。
// 方案没过、规划师缺事实、预算到线都只是同一份等待事实；谁写谁拼一份，卡片就会各长各的。
import { applyRoundChange } from '../../../rounds/command.js'

const waiting = current => typeof current.openQuestion === 'string' && current.openQuestion.trim() !== ''

// 已经有一张问题卡时不叠第二张。mutate 和事件在同一个事务里，调用方只交领域字段。
export const askQuestion = ({
  store,
  roomId,
  text,
  at = Date.now(),
  mutate = null,
  events = [],
} = {}) => applyRoundChange(store, roomId, current => {
  if (waiting(current)) return null
  current.openQuestion = text
  if (typeof mutate === 'function') mutate(current, at)
  return { events: [{ type: 'question.asked', payload: { text } }, ...events] }
})

// 方案没过：同一句原因又回来了，说明再交一版未必有用，卡片上要标出来。
export const askPlanFix = ({
  store,
  roomId,
  text,
  plain,
  fix = 'planner',
  technical = '',
  at = Date.now(),
} = {}) => askQuestion({
  store,
  roomId,
  text,
  at,
  mutate: current => {
    const repeated = typeof current.lastPlanBlock?.plain === 'string' && current.lastPlanBlock.plain === plain
    current.planBlock = { plain, fix, technical, at, ...(repeated ? { repeated: true } : {}) }
  },
})

// 用户回答了：把这一版等待收进上一张卡（重复原因要留得住），清掉当前卡。
export const clearPlanWait = ({ store, roomId } = {}) => applyRoundChange(store, roomId, current => {
  const hasQuestion = current.openQuestion !== null && current.openQuestion !== undefined
  const hasBlock = current.planBlock !== null && current.planBlock !== undefined
  if (!hasQuestion && !hasBlock) return null
  current.openQuestion = null
  current.lastPlanBlock = current.planBlock ?? null
  current.planBlock = null
  return { events: [] }
})
