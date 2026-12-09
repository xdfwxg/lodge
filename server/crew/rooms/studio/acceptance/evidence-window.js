// 这一步这一拍的证据：只看最后一次重做之后交回的东西。
// 认领对账和检查收集必须用同一个窗口；两边各写一份，重做边界迟早会漂。
import { reworkFloor } from '../../../../../shared/attempt.js'

export const evidenceWindowOf = ({ messages, stageIndex = 0 } = {}) => {
  const floor = reworkFloor(messages, stageIndex)
  return (Array.isArray(messages) ? messages : []).filter(message => (
    message?.kind === 'evidence' &&
    (message.meta?.stage ?? 0) === stageIndex &&
    (message.seq ?? 0) > floor
  ))
}
