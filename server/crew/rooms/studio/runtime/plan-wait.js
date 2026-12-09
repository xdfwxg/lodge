// 房间停在“等你回答”：openQuestion、planBlock 和 question.asked 只从这里写。
// 方案没过、规划师缺事实、预算到线都只是同一份等待事实；谁写谁拼一份，卡片就会各长各的。
import { applyRoundEvents } from '../../../rounds/command.js'
import { blockedEventOf } from '../block.js'

// 已经有一张问题卡时不叠第二张；reducer 里还会再判一次，这里只负责发事件。
export const askQuestion = ({
  store,
  roomId,
  text,
  at = Date.now(),
  planBlock = null,
  blocked = null,
} = {}) => {
  const events = [{
    type: 'question.asked',
    payload: {
      text,
      at,
      ...(planBlock === null ? {} : { planBlock }),
    },
  }]
  // 预算到线等既能问人、又要写明停因的出口：停因是同一份等待的一部分，同一次写入落两条事件。
  if (blocked !== null) events.push(blockedEventOf({ ...blocked }))
  return applyRoundEvents({ store, roomId, events })
}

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
  planBlock: { plain, fix, technical, at },
})

// 用户回答了：把这一版等待收进上一张卡（重复原因要留得住），清掉当前卡。
export const clearPlanWait = ({ store, roomId } = {}) => applyRoundEvents({
  store,
  roomId,
  events: [{ type: 'question.answered', payload: {} }],
})
