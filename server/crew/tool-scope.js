// 工具面按角色裁剪：基座的 agents 协调面所有成员都隐藏；房间判定工具只给规划和验收。
// 同一个判定服务里再按角色分开：规划师不拿验收判定，验收员只拿 submit_verdict。
// 不能按名字禁原生工具：claudeAgent 不支持收窄 native:*，写了 native:SendMessage 会让整个回合起不来。
const RENDER_TOOLS = ['render_image', 'compare_images']
export const GATE_TOOLS = [
  'submit_verdict',
  'submit_work',
  'claim_task',
  'submit_decision',
  'submit_plan',
  'amend_acceptance',
  'ask_decision',
  'ask_question',
  'rewind_stage',
  'stop_round',
  'resume_round',
  'request_scope',
  ...RENDER_TOOLS,
]
const GATE_DENIED_BY_ROLE = Object.freeze({
  // 规划和验收不交工作结果；执行官只交工作结果，不碰方案和判定。
  // 渲染/比较是三类角色都能用的工作台工具，不随交付权限一起被收走。
  planner: ['submit_verdict', 'submit_work', 'claim_task', 'request_scope'],
  verifier: GATE_TOOLS.filter(tool => tool !== 'submit_verdict' && !RENDER_TOOLS.includes(tool)),
  // 执行官只留认领、交回、申请扩包和渲染：边界在它手里是可申请的，不是偷偷改的。
  executor: GATE_TOOLS.filter(tool => !['submit_work', 'claim_task', 'request_scope'].includes(tool) && !RENDER_TOOLS.includes(tool)),
  participant: ['*'],
})

// 权限桥和工具面共用同一份角色规则；空工具名或别的 MCP 一律拒绝。
export const gateToolAllowed = (member, tool) => {
  const kind = member?.roleKind ?? member?.role
  const denied = GATE_DENIED_BY_ROLE[kind]
  if (denied === undefined || denied.includes('*')) return false
  const text = String(tool ?? '')
  const name = GATE_TOOLS.find(item => [
    item,
    `mcp:lodge_gate:${item}`,
    `mcp__lodge_gate__${item}`,
    `lodge_gate:${item}`,
    `lodge_gate_${item}`,
    `lodge_gate.${item}`,
  ].includes(text))
  return name !== undefined && !denied.includes(name)
}

// 只有基座声明了 exact（能按成员收窄工具面）的驱动，才可以靠“直接做”省掉逐次审批；
// 其他驱动只能让审批桥继续裁决，否则角色权限会被绕过。不按引擎 id 猜。
export const supportsToolScoping = scope => scope === 'exact'

export const toolScopeFor = member => {
  const kind = member?.roleKind ?? member?.role
  const deny = ['mcp:agents:*']
  const denied = GATE_DENIED_BY_ROLE[kind]
  if (denied !== undefined) {
    deny.push(...denied.map(tool => `mcp:lodge_gate:${tool}`))
  }
  // 工作室要用户拍板时走 lodge_gate_ask_decision；基座的通用提问卡不在这里用。
  if (kind === 'planner' || kind === 'executor' || kind === 'verifier') deny.push('mcp:ogb:ask_user')
  return { deny }
}

// 原生工具面按成员权限派生：基座只拿到这份声明，没声明的成员不给工具。
// 放进身体设置的 nativeTools，只有 pi 这类支持收窄的驱动会读；别的驱动忽略它。
const NATIVE_TOOLS = Object.freeze({
  read: ['read', 'grep', 'find', 'ls'],
  write: ['write', 'edit'],
  exec: ['bash'],
})

export const nativeToolsFor = member => {
  const permissions = member?.permissions ?? {}
  return [
    ...(permissions.read === true ? NATIVE_TOOLS.read : []),
    ...(permissions.write === true ? NATIVE_TOOLS.write : []),
    ...(permissions.exec === true ? NATIVE_TOOLS.exec : []),
  ]
}

// 工作副本能不能写：成员显式声明的优先（规划师能跑命令，但副本只读——跑命令改不了文件）；
// 没声明时从权限派生，有写或执行权的成员拿可写副本。
export const workCopyFor = member => {
  if (member?.workCopy === 'read-only' || member?.workCopy === 'read-write') return member.workCopy
  const permissions = member?.permissions ?? {}
  return permissions.write === true || permissions.exec === true ? 'read-write' : 'read-only'
}

// 档位由平台决定：macOS 的严格档没有例外，每个成员都在一次性 HOME、读白名单里跑；
// Windows 只有标准档，租约不写 profile 时基座按平台默认走（见 sandbox::default_profile）。
// pi / claude / codex 都在真实回合里验过：codex 的配置从 CODEX_HOME 读，凭据由基座注入环境，
// 不碰真实 ~/.codex；`/etc` 与 `/private/etc` 两种写法都放行（见 sandbox/plan.rs 的 codex 回归）。
// 要显式降档只能在租约里写 `profile: "standard"`，不在这里开口子。
