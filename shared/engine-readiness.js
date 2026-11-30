// 模型的三件事只有这一份：默认模型、可选模型、某模型在不在可选范围。
export const defaultModelOf = engine => (
  typeof engine?.models?.default === 'string' ? engine.models.default.trim() : ''
)

export const modelOptionsOf = engine => (
  Array.isArray(engine?.models?.options) ? engine.models.options : []
)

export const offersModel = (engine, modelId) => {
  const id = typeof modelId === 'string' ? modelId.trim() : ''
  if (id === '') return true
  // 模型由 CLI 自己配置（claude）或标成了快模型：显式给的名字原样交给命令行。
  if (engine?.models?.source === 'cli' || engine?.models?.fast === id) return true
  return id === defaultModelOf(engine) || modelOptionsOf(engine).some(option => option?.id === id)
}

// “这家模型现在能不能干活”只在这里判断：列表、登录入口、服务端门禁读同一份规则。
export const engineHasModel = engine => {
  if (engine?.models === undefined || engine?.models === null) return true
  // 模型由 CLI 自己的配置决定（claude）：没有模型清单也能跑，不是“没配模型”。
  if (engine.models.source === 'cli') return true
  if (defaultModelOf(engine) !== '') return true
  return modelOptionsOf(engine).some(item => typeof item?.id === 'string' && item.id !== '')
}

// 模型在界面上怎么称呼：CLI 默认的说不成模型名。
export const modelLabelOf = engine => {
  const model = defaultModelOf(engine)
  if (model !== '') return model
  return engine?.models?.source === 'cli' ? '默认模型' : ''
}

// 能不能进工作室只问两件事：能动手、交得回。
// 审批卡是驱动的一项能力，不是入场券——沙箱才是边界，外部动作的保证不靠这张卡。
export const engineBlockReason = (engine, { requireActing = false } = {}) => {
  if (engine === undefined || engine === null) return '没有这个 Agent'
  if (engine.available !== true) return engine.reason === '' || engine.reason === undefined ? 'Agent 不可用' : engine.reason
  if (engine.authenticated === false) return '登录失效'
  if (!engineHasModel(engine)) return '没有配置模型'
  if (requireActing !== true) return ''
  // 没有工具面的驱动根本做不了要动手的活。
  if (engine.capabilities?.tools !== true) return '还不能改文件、跑命令'
  // 挂不上 gate 就交不回方案或判定：能干活，但工作室里没法收口。
  if (engine.capabilities?.contracts !== true) return '还没接交回结果的工具'
  return ''
}

// 引擎不能用的说法只有这一份：服务端拒绝、成员卡、换身体都用同一句，只按场景换主语。
const engineSubjectOf = reason => (
  ['没有配置模型', '还不能改文件、跑命令', '还没接交回结果的工具'].includes(reason)
    ? '这个模型'
    : '这个 Agent'
)

export const engineBlockCopy = (reason, { subject = engineSubjectOf(reason), available = '' } = {}) => {
  // 主语以拉丁字母结尾时补一个空格（“这个 Agent 还没登录”），中文主语直接接。
  const join = /[A-Za-z0-9]$/.test(subject) ? ' ' : ''
  if (reason === '没有这个 Agent') {
    return `${subject}${join}现在不可用；可用：${available === '' ? '没有' : available}`
  }
  const detail = {
    '登录失效': '还没登录。',
    '没有配置模型': '还没有可用模型。',
    '还不能改文件、跑命令': '这一版还不能改文件、跑命令。',
    '还没接交回结果的工具': '还交不回结果，工作室用不了。',
  }[reason]
  return detail === undefined ? `${subject}${join}现在不可用：${reason}` : `${subject}${join}${detail}`
}

export const engineReady = (engine, options = {}) => engineBlockReason(engine, options) === ''

// 外部动作会不会先问人：有的引擎自己有审批通道（`approvalReview`），
// 没有的由基座网关在外部 MCP 工具转发前问（`mcpApproval`）。判定只在这里写一次。
export const asksBeforeExternalAction = engine => (
  engine?.capabilities?.approvalReview === true || engine?.capabilities?.mcpApproval === true
)

// 实例 id 是唯一入口；模型或厂商名写错时，先按“哪个实例正好提供这个模型”认一次，
// 认不出来再把可用的清单原样交回去，让规划师同一回合就能改对。
export const resolveEngine = (engines, engineId, modelId = '') => {
  const list = Array.isArray(engines) ? engines : []
  const byId = list.find(item => item?.id === engineId)
  if (byId !== undefined) return byId
  if (modelId === '') return undefined
  const byModel = list.filter(item => modelOptionsOf(item).some(option => option?.id === modelId))
  return byModel.length === 1 ? byModel[0] : undefined
}

const engineLine = engine => {
  const options = modelOptionsOf(engine).map(option => option?.id).filter(Boolean)
  return `${engine?.id ?? '?'}${options.length === 0 ? '' : ` · ${options.join(' / ')}`}`
}

export const availableEngines = engines => {
  const list = (Array.isArray(engines) ? engines : []).filter(item => item?.available === true || modelOptionsOf(item).length > 0)
  return list.map(engineLine).join('、')
}

export const modelBlockReason = (engine, modelId) => {
  if (engine === undefined || engine === null || modelId === '') return ''
  const options = modelOptionsOf(engine).map(option => option?.id).filter(Boolean)
  if (options.length === 0) return ''
  return offersModel(engine, modelId) ? '' : `这个模型不在可用列表里；${engine.id} 可用：${options.join(' / ')}`
}

export const engineBlockLabel = reason => (
  reason === '登录失效' ? '未登录'
    : reason === '没有配置模型' ? '未配置模型'
      : '不能执行'
)

const canAct = engine => engine.capabilities?.tools === true && engine.capabilities?.contracts === true

export const engineReadiness = (engines, { requireActing = false } = {}) => {
  const list = Array.isArray(engines) ? engines : []
  const installed = list.filter(item => item.available === true)
  const usable = installed.filter(item => item.authenticated !== false)
  const withModel = usable.filter(item => engineHasModel(item))
  const ready = withModel.filter(item => requireActing !== true || canAct(item))
  const missingLogin = installed.filter(item => item.authenticated === false && (
    requireActing !== true || canAct(item)
  ))
  const loginTargets = missingLogin.filter(item => Array.isArray(item.login?.args))
  const manualLogin = missingLogin.filter(item => !Array.isArray(item.login?.args))
  const noModels = usable.filter(item => !engineHasModel(item))
  // 能聊天、但进不了工作室的：说清差哪一件事，别用“不会先问你”当结论。
  const noActing = requireActing === true
    ? withModel.filter(item => !canAct(item))
    : []
  return {
    installed,
    ready,
    missingLogin,
    loginTargets,
    manualLogin,
    noModels,
    noActing,
    canStart: ready.length > 0,
  }
}
