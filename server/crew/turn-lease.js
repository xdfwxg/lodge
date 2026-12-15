import { nativeToolsFor, supportsToolScoping, toolScopeFor, workCopyFor } from './tool-scope.js'
import { CLOSURE_TOOLS, closureToolsOf } from '../../shared/turn-receipt.js'
import { TURN_BUDGET } from '../../shared/turn-budget.js'

// 验收员只判平台判不了的那部分：读几个文件、跑两条命令、交判定。
// 它和执行官共用一份大预算时，一个三十行的小改动也能看掉五六分钟；
// 单独收紧到 40 次工具调用、5 分钟：判得完就交，判不完如实说“交给人”。
// 五分钟是上限，不是目标——真空转由空闲窗口（两分钟没输出）先停。
export const VERIFIER_BUDGET = Object.freeze({
  ...TURN_BUDGET,
  toolCalls: 40,
  maxMs: 5 * 60_000,
})

const budgetFor = member => (
  member?.roleKind === 'verifier' || member?.role === 'verifier' ? VERIFIER_BUDGET : TURN_BUDGET
)
import { approvalOf, networkModeOf } from '../../shared/room-policy.js'
import { SITE_LIMIT, normalizeSites, sitesOf } from '../../shared/egress-scope.js'

// 一回合的完整授权只有一个对象：工具面、副本读写、MCP、预算、档位、网络、审批。
// 适配层只做透传；新增一条声明只改这里，不会在某个白名单里被悄悄丢掉。
// 基座只读 settings.lease，不再读散字段。
const unique = values => [...new Set(values.filter(value => typeof value === 'string' && value !== ''))]

const serversOf = (grants = [], roomTools = []) => unique([
  ...grants.filter(grant => typeof grant?.server === 'string').map(grant => grant.server),
  ...roomTools,
])

// 租约是平台的契约：拼错一个键不应该静默降权，构造时就把形状卡住。
const ENUMS = Object.freeze({
  copy: new Set(['read-write', 'read-only']),
  approval: new Set(['ask', 'auto']),
  profile: new Set(['standard', 'strict']),
  network: new Set(['proxy', 'model', 'none']),
})

const stringList = (value, label) => {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || item.trim() === '')) {
    throw new Error(`租约的 ${label} 必须是字符串数组`)
  }
  return value
}

export const assertLease = lease => {
  if (lease === null || typeof lease !== 'object' || Array.isArray(lease)) throw new Error('租约必须是一个对象')
  stringList(lease.tools?.native, 'tools.native')
  stringList(lease.tools?.deny, 'tools.deny')
  stringList(lease.tools?.contract, 'tools.contract')
  stringList(lease.mcp?.servers, 'mcp.servers')
  stringList(lease.mcp?.auto, 'mcp.auto')
  if (!ENUMS.copy.has(lease.work?.copy)) throw new Error(`租约的 work.copy 只能是 read-write / read-only，收到 ${lease.work?.copy}`)
  if (!ENUMS.approval.has(lease.approval)) throw new Error(`租约的 approval 只能是 ask / auto，收到 ${lease.approval}`)
  if (lease.profile !== undefined && !ENUMS.profile.has(lease.profile)) throw new Error(`租约的 profile 只能是 standard / strict，收到 ${lease.profile}`)
  if (!ENUMS.network.has(lease.network)) throw new Error(`租约的 network 只能是 proxy / model / none，收到 ${lease.network}`)
  if (lease.denials !== undefined && typeof lease.denials !== 'boolean') throw new Error('租约的 denials 只能是 true / false')
  const closure = lease.closure
  if (closure?.mode === 'required') {
    // 一个回合可能以几种方式收口（规划师尤其如此）；租约声明整组，任一命中即闭环。
    const known = new Set(Object.values(CLOSURE_TOOLS).flat())
    if (!Array.isArray(closure.tools) || closure.tools.length === 0) {
      throw new Error('租约要求的闭环工具必须是一组工具')
    }
    for (const tool of closure.tools) {
      if (!known.has(tool)) throw new Error(`租约要求的闭环工具不认识：${tool}`)
    }
  } else if (closure?.mode !== 'none') {
    throw new Error('租约的 closure.mode 只能是 required / none')
  }
  for (const key of ['fileBytes', 'processes']) {
    if (!Number.isFinite(lease.limits?.[key]) || lease.limits[key] <= 0) throw new Error(`租约的 limits.${key} 必须是正数`)
  }
  if (!Number.isFinite(lease.budget?.toolCalls) || !Number.isFinite(lease.budget?.maxMs)) {
    throw new Error('租约的 budget 要写 toolCalls 和 maxMs')
  }
  if (lease.sites !== undefined) {
    if (!Array.isArray(lease.sites) || lease.sites.length > SITE_LIMIT) {
      throw new Error(`租约的 sites 必须是至多 ${SITE_LIMIT} 个主机名的数组`)
    }
    for (const site of lease.sites) {
      if (normalizeSites([site])[0] !== site) throw new Error(`租约的 site 不是主机名：${site}`)
    }
  }
  return lease
}

const sitesFor = (member, policy, room, engineSites = []) => {
  const role = member?.roleKind ?? member?.role
  const base = sitesOf(policy, { role })
  if (role === 'verifier') return base
  const extra = room === null || room === undefined ? [] : normalizeSites(room.egressSites)
  // 引擎自己的控制面：房间等级允许上网才带上；只连模型时装了它也起不来，选择引擎时就排除了。
  const own = networkModeOf(policy) === 'model' ? [] : normalizeSites(engineSites)
  return normalizeSites([...base, ...extra, ...own])
}

export const turnLeaseFor = ({
  member,
  scope = '',
  policy = null,
  grants = [],
  roomTools = [],
  contractTools = [],
  room = null,
  engineSites = [],
}) => {
  const closureTools = closureToolsOf(member?.roleKind ?? member?.role)
  return assertLease({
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
  // 被派活、给判定的角色必须闭环：只有这组工具能关闭这一回合，别的提交不算数。
  closure: closureTools.length === 0
    ? { mode: 'none' }
    : { mode: 'required', tools: [...closureTools] },
  approval: policy === null
    ? (member?.approval ?? 'ask')
    : (supportsToolScoping(scope) ? approvalOf(policy) : 'ask'),
  budget: budgetFor(member),
  // 档位不写死：不写 profile 时基座按平台默认（macOS 严格档，Windows 标准档）。
  // 要显式降档只能在这里写 profile: 'standard'，不能按平台悄悄发明第三种档位。
  limits: { fileBytes: TURN_BUDGET.fileBytes, processes: TURN_BUDGET.processes },
  network: policy === null ? 'proxy' : networkModeOf(policy),
  // 允许的网站：平台按房间等级给出，再加上这间房显式加过的网站；
  // 验收员只连模型，没有额外网站（边界放宽也不改它的只读姿态）。
  sites: sitesFor(member, policy, room, engineSites),
  // 越界进时间线：工作室每一步都把被边界挡住的动作报上来，归到这一回合。
  denials: true,
  })
}

// 主持人只占一个基座席位：没有工具，副本只读，网络按房间默认。
export const hostLease = ({ approval = 'ask', grants = [], roomTools = [] } = {}) => assertLease({
  closure: { mode: 'none' },
  tools: { native: [], deny: [], contract: [] },
  work: { copy: 'read-only' },
  mcp: { servers: serversOf(grants, roomTools), auto: [] },
  approval,
  budget: TURN_BUDGET,
  limits: { fileBytes: TURN_BUDGET.fileBytes, processes: TURN_BUDGET.processes },
  network: 'proxy',
  // 主持人自己不需要额外网站：只连模型和已声明的本机端口。
  sites: [],
})
