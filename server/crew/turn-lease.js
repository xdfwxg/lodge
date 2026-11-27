import { executionProfileFor, nativeToolsFor, supportsToolScoping, toolScopeFor, workCopyFor } from './tool-scope.js'
import { TURN_BUDGET } from '../../shared/turn-budget.js'
import { approvalOf, networkModeOf } from '../../shared/room-policy.js'

// 一回合的完整授权只有一个对象：工具面、副本读写、MCP、预算、档位、网络、审批。
// 适配层只做透传；新增一条声明只改这里，不会在某个白名单里被悄悄丢掉。
// 基座只读 settings.lease，不再读散字段。
const unique = values => [...new Set(values.filter(value => typeof value === 'string' && value !== ''))]

const serversOf = (grants = [], roomTools = []) => unique([
  ...grants.filter(grant => typeof grant?.server === 'string').map(grant => grant.server),
  ...roomTools,
])

export const turnLeaseFor = ({
  member,
  engine = '',
  policy = null,
  grants = [],
  roomTools = [],
  contractTools = [],
}) => ({
  tools: {
    native: nativeToolsFor(member),
    // deny 选择器来自角色规则；`native:` / `mcp:` 的翻译由基座做，不在这里解释。
    deny: Array.isArray(toolScopeFor(member)?.deny) ? toolScopeFor(member).deny : [],
    contract: unique(contractTools),
  },
  work: { copy: workCopyFor(member) },
  mcp: {
    servers: serversOf(grants, roomTools),
    // 工作区已经同意的提供方：这些服务器的工具不再逐条问。
    auto: unique(grants
      .filter(grant => grant?.approval === 'auto' && typeof grant?.server === 'string')
      .map(grant => grant.server)),
  },
  // 被派活、给判定的角色必须闭环：没有调用自己的提交工具，基座会把这一回合记成“没有交回”。
  closure: ['planner', 'executor', 'verifier'].includes(member?.roleKind ?? member?.role) ? 'required' : 'none',
  approval: policy === null
    ? member?.approval
    : (supportsToolScoping(engine) ? approvalOf(policy) : 'ask'),
  budget: TURN_BUDGET,
  profile: executionProfileFor(member, engine),
  limits: { fileBytes: TURN_BUDGET.fileBytes, processes: TURN_BUDGET.processes },
  network: policy === null ? 'proxy' : networkModeOf(policy),
})

// 主持人只占一个基座席位：没有工具，副本只读，网络按房间默认。
export const hostLease = ({ approval = 'ask', grants = [], roomTools = [] } = {}) => ({
  closure: 'none',
  tools: { native: [], deny: [], contract: [] },
  work: { copy: 'read-only' },
  mcp: { servers: serversOf(grants, roomTools), auto: [] },
  approval,
  budget: TURN_BUDGET,
  profile: 'strict',
  limits: { fileBytes: TURN_BUDGET.fileBytes, processes: TURN_BUDGET.processes },
  network: 'proxy',
})
