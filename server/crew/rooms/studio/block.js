// 一步为什么停住，只有这一份形状和事件。写停因的模块只给事实，
// 不再各自拼 stage/reason/at，也不再有人用裸字符串漏掉常量。
import { BLOCKED_REASON } from '../../../../shared/states.js'

export const blockedOf = ({ stage, reason, at = Date.now(), ...fields } = {}) => ({
  stage,
  reason: BLOCKED_REASON[reason] ?? reason,
  at,
  ...fields,
})

export const blockedEventOf = ({ stage, reason, ...fields } = {}) => ({
  type: 'stage.blocked',
  payload: {
    stage,
    reason: BLOCKED_REASON[reason] ?? reason,
    ...fields,
  },
})
