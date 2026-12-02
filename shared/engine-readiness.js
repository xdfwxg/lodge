// “这家 Agent 现在能不能干活”只在这里判断：列表、登录入口、服务端门禁读同一份规则。
// 产品只认引擎：模型是引擎自己的身体，这里不看、不问、也不替它挑。
// 能不能进工作室只问两件事：能动手、交得回。
// 审批卡是驱动的一项能力，不是入场券——沙箱才是边界，外部动作的保证不靠这张卡。
export const engineBlockReason = (engine, { requireActing = false } = {}) => {
  if (engine === undefined || engine === null) return '没有这个 Agent'
  if (engine.available !== true) return engine.reason === '' || engine.reason === undefined ? 'Agent 不可用' : engine.reason
  // 在真实沙箱里跑一个最小回合都起不来：这不是能力判断，是在这台机器的边界里不可用。
  if (engine.sandboxCheck?.status === 'failed') return `在这台机器的边界里起不来：${engine.sandboxCheck.reason ?? ''}`.trim()
  if (engine.authenticated === false) return '登录失效'
  if (requireActing !== true) return ''
  // 没有工具面的驱动根本做不了要动手的活。
  if (engine.capabilities?.tools !== true) return '还不能改文件、跑命令'
  // 挂不上 gate 就交不回方案或判定：能干活，但工作室里没法收口。
  if (engine.capabilities?.contracts !== true) return '还没接交回结果的工具'
  return ''
}

export const engineBlockCopy = (reason, { subject = '这个 Agent', available = '' } = {}) => {
  // 主语以拉丁字母结尾时补一个空格（“这个 Agent 还没登录”），中文主语直接接。
  const join = /[A-Za-z0-9]$/.test(subject) ? ' ' : ''
  if (reason === '没有这个 Agent') {
    return `${subject}${join}现在不可用；可用：${available === '' ? '没有' : available}`
  }
  const detail = {
    '登录失效': '还没登录。',
    '还不能改文件、跑命令': '这一版还不能改文件、跑命令。',
    '还没接交回结果的工具': '还交不回结果，工作室用不了。',
  }[reason]
  if (detail === undefined && reason.startsWith('在这台机器的边界里起不来')) {
    return `${subject}${join}${reason.startsWith('在这台机器的边界里起不来：') ? reason : '在这台机器的边界里起不来。'}`
  }
  return detail === undefined ? `${subject}${join}现在不可用：${reason}` : `${subject}${join}${detail}`
}

export const engineReady = (engine, options = {}) => engineBlockReason(engine, options) === ''

// 还没接入/没检查过的引擎也能被选：第一次真的要用时会自动登记。
// 已知不能用的（没装、没登录、工具面不够）仍然按 engineBlockReason 拦。
export const engineSelectable = (engine, options = {}) => (
  engine !== undefined && engine !== null
  && (engine.state === 'unsupported' || engine.state === 'unknown' || engineBlockReason(engine, options) === '')
)

// 外部动作会不会先问人：有的引擎自己有审批通道（`approvalReview`），
// 没有的由基座网关在外部 MCP 工具转发前问（`mcpApproval`）。判定只在这里写一次。
export const asksBeforeExternalAction = engine => (
  engine?.capabilities?.approvalReview === true || engine?.capabilities?.mcpApproval === true
)

// 实例 id 是唯一入口：引擎就是这台机器上的一个 Agent。
export const resolveEngine = (engines, engineId) => {
  const list = Array.isArray(engines) ? engines : []
  return list.find(item => item?.id === engineId)
}

export const availableEngines = engines => (Array.isArray(engines) ? engines : [])
  .filter(item => item?.available === true)
  .map(item => item.id)
  .join('、')

export const engineBlockLabel = reason => (
  reason === '登录失效' ? '未登录' : '不能执行'
)

const canAct = engine => engine.capabilities?.tools === true && engine.capabilities?.contracts === true

export const engineReadiness = (engines, { requireActing = false } = {}) => {
  const list = Array.isArray(engines) ? engines : []
  // 本机找到的：可用、没检查过、装了还没接入。没装的不进产品清单。
  const found = list.filter(item => item?.state !== 'unavailable')
  const installed = found.filter(item => item.available === true)
  const usable = installed.filter(item => item.authenticated !== false)
  const ready = usable.filter(item => requireActing !== true || canAct(item))
  const missingLogin = installed.filter(item => item.authenticated === false && (
    requireActing !== true || canAct(item)
  ))
  const loginTargets = missingLogin.filter(item => Array.isArray(item.login?.args))
  const manualLogin = missingLogin.filter(item => !Array.isArray(item.login?.args))
  // 能聊天、但进不了工作室的：说清差哪一件事，别用“不会先问你”当结论。
  const noActing = requireActing === true ? usable.filter(item => !canAct(item)) : []
  return {
    found,
    installed,
    ready,
    missingLogin,
    loginTargets,
    manualLogin,
    noActing,
    // 登录好的能直接开工；没接入/没检查的会在第一次使用时自动登记。
    // 登录失效的还是要先登录，不能拿“找到了”冒充能开工。
    canStart: ready.length > 0 || found.some(item => item.state === 'unsupported' || item.state === 'unknown'),
  }
}
