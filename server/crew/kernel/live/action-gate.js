import { memberOf } from '../../room-members.js'

// 独立守门检查：只看动作、成员角色与房间约束，不看执行官的对话。
// 它给建议，不替人做最终决定；审批权仍在人手里。
//
// 动作分类只有一份：`external-actions.js` 的 RULES 在开卡之前已经给出 kind 与 label，
// 这里不再重认一遍命令——两张表一旦各自演化，同一张卡就会有两个说法。
const DENY_KINDS = new Set(['privilege', 'delete'])
const REVIEW_KINDS = new Set(['push', 'install', 'network', 'message'])

const constrains = (room, kind) => {
  const text = [
    ...(Array.isArray(room?.constraints) ? room.constraints : []),
  ].join('\n')
  if (kind === 'push' && /(不|禁止|不要).{0,8}(push|推送)|no push/i.test(text)) return '房间约束禁止 push'
  if (kind === 'network' && /(不|禁止|不要).{0,8}(联网|网络)|no network/i.test(text)) return '房间约束禁止联网'
  if (kind === 'install' && /(不|禁止|不要).{0,8}(安装|依赖)|no install/i.test(text)) return '房间约束禁止安装依赖'
  return null
}

export const reviewExternalAction = ({ approval, room }) => {
  const kind = typeof approval?.kind === 'string' ? approval.kind : ''
  const label = typeof approval?.label === 'string' && approval.label !== '' ? approval.label : ''
  const role = memberOf(room, approval?.memberId)?.role
  const reasons = []
  let risk = 'low'
  let decision = 'allow'

  if (role === 'lead' || role === 'verifier') {
    decision = 'deny'
    risk = 'high'
    reasons.push(`${role === 'lead' ? '规划师' : '验收员'}不能产生外部写入`)
  }
  if (DENY_KINDS.has(kind)) {
    decision = 'deny'
    risk = 'high'
    reasons.push(label === '' ? '会改动不可逆的东西' : label)
  } else if (REVIEW_KINDS.has(kind) && decision !== 'deny') {
    decision = 'review'
    if (risk === 'low') risk = 'medium'
    if (label !== '') reasons.push(label)
  }
  const constraint = constrains(room, kind)
  if (constraint !== null) {
    decision = 'deny'
    risk = 'high'
    reasons.push(constraint)
  }
  return {
    decision,
    risk,
    reasons: [...new Set(reasons)],
    context: 'independent',
    basis: '动作分类 + 成员角色 + 房间约束，不读执行官对话',
    at: Date.now(),
  }
}
