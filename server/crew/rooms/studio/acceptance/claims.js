import { reworkFloor } from '../../../../../shared/attempt.js'

// 执行官交回时认领的契约要求：平台只做一次集合对账，不靠验收员从整段 diff 里反推。
// 只看这一拍（最后一次重做之后）的证据：上一拍认领过、这一拍没做的，不能再算数。
export const claimsOf = ({ messages, stage, stageIndex }) => {
  const required = [...new Set(
    (Array.isArray(stage?.clauseIds) ? stage.clauseIds : [])
      .filter(id => typeof id === 'string' && id !== ''),
  )]
  if (required.length === 0) return { required: [], used: false, claimed: [], unclaimed: [] }
  const floor = reworkFloor(messages, stageIndex)
  const claimed = new Set()
  // 有人用了认领这一栏，才拿它做对账；整轮都没人写，就按工作本身复核，不拿新栏位卡旧回合。
  let used = false
  for (const message of Array.isArray(messages) ? messages : []) {
    if (message?.kind !== 'evidence') continue
    if ((message.meta?.stage ?? 0) !== stageIndex) continue
    if ((message.seq ?? 0) <= floor) continue
    const list = Array.isArray(message.meta?.claimedOutcomes) ? message.meta.claimedOutcomes : []
    if (list.length === 0) continue
    used = true
    for (const id of list) claimed.add(id)
  }
  return {
    required,
    used,
    claimed: required.filter(id => claimed.has(id)),
    unclaimed: required.filter(id => !claimed.has(id)),
  }
}
