import { factsAskTextOf, missingFactsLabelOf } from '../../../../../shared/product-copy.js'
import { systemNotice } from '../../../notices.js'
import { ownerOfMissingFacts } from '../plan/turn-facts.js'

// 缺事实时唯一的写法：一条事件、一条通知，调用方只决定这一拍叫什么。
// 事件形状和通知形状只能有一份，否则指标和界面各认一种，漏掉另一种。
export const holdForMissingFacts = ({
  store,
  roomId,
  kind,
  stage,
  missing,
  prefix,
  extra = null,
} = {}) => {
  const owner = ownerOfMissingFacts(missing)
  const text = `${prefix}缺内容，先不发：${missingFactsLabelOf(missing)}。${factsAskTextOf(owner)}`
  // 同一个缺口连续重试：只留一条。队列和续接会重跑同一拍，不能让时间线刷屏。
  // 只在时间线最后一条就是同一条通知时去重；中间有别的消息，说明是新的一次停。
  const last = typeof store.readMessages === 'function' ? store.readMessages(roomId).at(-1) ?? null : null
  if (last?.meta?.facts_missing === true && last.meta?.stage === stage && last.text === text) return owner
  store.appendEvent(roomId, 'turn.facts_missing', {
    kind,
    stage,
    missing,
    owner,
    ...(extra === null ? {} : extra),
  })
  // 走 systemNotice：它把消息标成 notice + show，时间线才看得见。
  // 直接写 meta.kind='facts_missing' 的消息会被界面当成后台账本吞掉，房间看起来像没动。
  systemNotice({
    store,
    roomId,
    text,
    meta: { facts_missing: true, stage },
  })
  return owner
}
