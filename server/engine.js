import { createBaseClient } from './base.js'
import { runSandboxSelfCheck } from './engine-selfcheck.js'
import { traceRetire } from './crew/retire-trace.js'
import { RUNTIME_EVENT } from './crew/runtime-port.js'
import { actionForTool } from '../shared/tool-action.js'
import { frameThread } from '../shared/base-contract.js'
import { limitCopyOf } from '../shared/limit-copy.js'

// Engine 适配器：把具体基座翻译成 crew 的 runtime 端口与规范化事件。
// 这是 Lodge 与基座之间唯一的 HTTP/词汇边界。基座冻结：不改基座本体；
// 新能力先加到 crew/runtime-port.js，再由这里适配。以后换自己的 runtime，
// 实现同一份端口并跑同一组契约测试即可。
const normalizeRoom = (group, responderName, runningBots = null) => {
  // 回合跑在成员自己的 bot 线程上，群上的 working 标记未必跟着动。
  // 以回合事件为准把“这位成员的回合还在跑”补进忙碌态，别让长命令被当成没接上。
  const runningMembers = (Array.isArray(group.memberIds) ? group.memberIds : [])
    .filter(id => runningBots?.has(id))
  return {
  id: group.id,
  name: group.name,
  sessionRef: group.threadId,
  goal: group.tasks?.[0]?.title ?? group.bulletin ?? group.name ?? '',
  working: group.working === true || runningMembers.length > 0,
  busyRef: typeof group.busyBotId === 'string' ? group.busyBotId : (runningMembers[0] ?? null),
  queue: Array.isArray(group.queue)
    ? group.queue.map(item => ({
      memberRef: item.botId,
      state: item.state,
      position: item.position,
      of: item.of,
      ...(item.waitingForBotId === undefined ? {} : { waitingForRef: item.waitingForBotId }),
    }))
    : [],
  holds: group.holds ?? {},
  heldMessages: group.heldMessages ?? {},
  tasks: Array.isArray(group.tasks) ? group.tasks : [],
  unread: group.unread === true,
  cwd: typeof group.cwd === 'string' && group.cwd !== ''
    ? group.cwd
    : typeof group.pinnedCwd === 'string' && group.pinnedCwd !== ''
      ? group.pinnedCwd
      : '',
  usage: {
    turns: group.usage?.turns ?? 0,
    costMicroUsd: Math.round((group.usage?.costUsd ?? 0) * 1_000_000),
    ...(Number.isFinite(group.usage?.input) || Number.isFinite(group.usage?.output)
      ? {
          tokens: {
            input: group.usage?.input ?? 0,
            output: group.usage?.output ?? 0,
            cachedInput: group.usage?.cachedInput ?? 0,
          },
        }
      : {}),
  },
  }
}

const normalizeActivity = (label, responderName) => (
  responderName === '' ? label : label.split(`${responderName}'s `).join('').split(responderName).join('执行')
)

// 语义动作的映射在 shared/tool-action.js；适配器只负责协议转换。

export const normalizeMessage = (raw, responderName) => {
  if (raw === null || typeof raw !== 'object') return null
  const common = {
    id: raw.id,
    at: raw.at ?? Date.now(),
    authorRef: raw.from?.botId ?? raw.digest?.botId ?? null,
    ...(typeof raw.sendId === 'string' ? { sendId: raw.sendId } : {}),
  }
  if (raw.role === 'user') {
    const text = typeof raw.text === 'string' ? raw.text : ''
    return text === '' ? null : { ...common, kind: 'text', role: 'user', text }
  }
  if (raw.kind === 'activity') {
    const tool = raw.tool ?? {}
    return {
      ...common,
      kind: 'activity',
      role: 'agent',
      text: normalizeActivity(String(tool.label ?? tool.name ?? '工具调用'), responderName),
      // 还没结束的调用没有 ok：留给房间判断“还在跑”，不要默认成成功。
      ok: typeof tool.ok === 'boolean' ? tool.ok : undefined,
      turnId: raw.turnId,
      tool: {
        id: tool.itemId,
        name: tool.name,
        input: tool.input,
        // 回执是判定工具把完整入参带回来的唯一通道；界面不看它，房间判定要看。
        ...(tool.output === undefined ? {} : { output: tool.output }),
        ...(tool.step === undefined || tool.step === null ? {} : { step: tool.step }),
        ...(typeof tool.spoken === 'string' ? { spoken: tool.spoken } : {}),
      },
    }
  }
  if (raw.kind === 'options' || raw.kind === 'question') {
    const card = raw.card ?? {}
    const options = Array.isArray(card.options)
      ? card.options
      : Array.isArray(card.choices) ? card.choices : []
    return {
      ...common,
      kind: 'question',
      role: 'agent',
      text: raw.text ?? '一张提问卡',
      ...(typeof card.requestId === 'string'
        ? {
          card: {
            requestId: card.requestId,
            requestType: card.requestType,
            tool: card.tool,
            action: actionForTool(card.tool),
            subtitle: card.subtitle,
            options: options.filter(option => typeof option === 'string'),
          },
        }
        : {}),
    }
  }
  if (raw.kind === 'digest') {
    const digest = raw.digest ?? {}
    const limit = digest.limit ?? null
    return {
      ...common,
      kind: 'turn',
      turn: {
        turnId: digest.turnId,
        at: digest.at ?? raw.at ?? common.at,
        durationMs: digest.durationMs,
        // 引擎自己报的实际模型：没有就不写，不拿房间里的声明冒充实际。
        ...(typeof digest.model === 'string' && digest.model !== '' ? { model: digest.model } : {}),
        // 保险丝断掉的事实由基座交，句子由产品写；没有事实才用基座的文字。
        reply: (limit === null ? '' : limitCopyOf(limit)) || (digest.reply ?? ''),
        // 终态是基座的事实，Lodge 只读：stopped/failed 的回合不是交付结果。
        ...(typeof digest.stopReason === 'string' && digest.stopReason !== '' ? { stopReason: digest.stopReason } : {}),
        toolCalls: digest.toolCalls,
        tools: digest.tools ?? [],
        usage: digest.usage,
        // 引擎到底报没报用量：没报就是 unknown，账上不把 0 当成没用过。
        ...(digest.usageReported === undefined ? {} : { usageReported: digest.usageReported }),
        hookCoverage: digest.hookCoverage,
        // 平台实际落下去的边界：随回合事实一起进房间，复核员能看到它。
        ...(digest.grant === undefined ? {} : { grant: digest.grant }),
        // 这一回合实际去过的远程主机（声明清单在 grant.sites 里）：交付凭它说清“只连过谁”。
        ...(digest.egress === undefined ? {} : { egress: digest.egress }),
        // 回合回执：生效的租约、工具调用、判定提交。业务读这一份，不拼活动文本。
        ...(digest.receipt === undefined ? {} : { receipt: digest.receipt }),
        // 保险丝事实：哪种上限、量到多少、谁占得最多（文案由产品渲染）。
        ...(limit === null ? {} : { limit }),
        // 停因的结构化细节（哪种时钟、上限多少）：房间据此说清“为什么停下”，不只写“被停下”。
        ...(digest.stopDetail === undefined ? {} : { stopDetail: digest.stopDetail }),
        // 实际加载的技能与 MCP 配置指纹：复现包说清这一回合用的是哪一版。
        ...(digest.sources === undefined ? {} : { sources: digest.sources }),
        // 这一回合是续跑还是从零开始、为什么：排障先看这一条。
        ...(digest.session === undefined ? {} : { session: digest.session }),
      },
    }
  }
  const text = typeof raw.text === 'string' ? raw.text.trim() : ''
  if (text === '') return null
  // 一次回答可能拆成几条 text：先一句过场，再给正文。带回回合身份，房间才能只留最后一条。
  return {
    ...common,
    kind: 'text',
    role: 'agent',
    text,
    ...(typeof raw.turnId === 'string' && raw.turnId !== ''
      ? {
        turnId: raw.turnId,
        // 只有 runtime 明确标了收尾才算收尾；不标就按一条完整发言处理，不当成过场。
        ...(typeof raw.turnTerminal === 'boolean' ? { turnFinal: raw.turnTerminal } : {}),
      }
      : {}),
  }
}

// 游标从外面给：引擎不读工作目录里的文件，默认不留游标。
// 只有真实的组合根（server/app.js）把 .data/base-cursor 接进来；测试和私有基座都不碰它。
export const createEngine = ({ client = createBaseClient(), cursor = null, instanceId = '' } = {}) => {
  const responderNames = new Map()
  const responderNameFor = sessionRef => responderNames.get(sessionRef) ?? ''

  const rooms = async () => {
    const bootstrap = await client.bootstrap()
    const responders = bootstrap.bots ?? []
    const list = (bootstrap.groups ?? []).map(group => {
      const responderId = group.defaultResponder?.botId ?? group.memberIds?.[0] ?? ''
      const responderName = responders.find(item => item.id === responderId)?.name ?? ''
      if (typeof group.threadId === 'string') responderNames.set(group.threadId, responderName)
      return normalizeRoom(group, responderName, runningBots)
    })
    return list
  }

  const history = async (sessionRef, { limit = 1000 } = {}) => {
    const page = await client.threadMessages(sessionRef, limit)
    const messages = (page.messages ?? [])
      .map(raw => normalizeMessage(raw, responderNameFor(sessionRef)))
      .filter(message => message !== null)
    return { messages }
  }

  const sendTurn = async ({ roomId, text, sendId, mentions = [], sessionScope = '', inputGroups = [] }) => {
    const body = await client.sendGroupMessage(roomId, text, {
      sendId,
      mentions,
      ...(sessionScope === '' ? {} : { sessionScope }),
      ...(inputGroups.length === 0 ? {} : { inputGroups }),
    })
    return {
      accepted: true,
      messageId: body?.message?.id ?? null,
      sendId: body?.message?.sendId ?? sendId ?? null,
      queued: body?.queued === true,
      queueId: typeof body?.queueId === 'string' ? body.queueId : null,
      threadId: typeof body?.threadId === 'string' ? body.threadId : null,
    }
  }

  const cancelRoomQueue = async (roomId, queueId) => {
    try {
      await client.cancelGroupQueue(roomId, queueId)
      return { cancelled: true }
    } catch (error) {
      const text = String(error?.message ?? error)
      return /base 404/.test(text) ? { cancelled: false, reason: '这条排队消息已经不在队列里' } : { cancelled: false, reason: text }
    }
  }

  // 插话三态：steered 已进入运行中的回合；refused 确定没进；indeterminate 可能已进，不能重发。
  const steerRoomQueue = async (roomId, queueId) => {
    try {
      const body = await client.steerGroupQueue(roomId, queueId)
      if (body?.steered === true) {
        return {
          outcome: 'steered',
          messageIds: Array.isArray(body.messages) ? body.messages.map(message => message.id).filter(Boolean) : [],
          queueIds: Array.isArray(body.queueIds) ? body.queueIds : [],
        }
      }
      if (body?.queued === true) return { outcome: 'refused', reason: '引擎不能插话，消息留在队列' }
      return { outcome: 'indeterminate', reason: '基座没有给出明确结果' }
    } catch (error) {
      const text = String(error?.message ?? error)
      return /base (404|409)/.test(text)
        ? { outcome: 'refused', reason: text }
        : { outcome: 'indeterminate', reason: text }
    }
  }

  const answerCard = async ({ sessionRef, requestId, behavior, message }) => {
    if (typeof sessionRef !== 'string' || typeof requestId !== 'string') throw new Error('卡片缺少线程或请求 id')
    if (!['allow', 'deny', 'answer'].includes(behavior)) throw new Error('卡片只接受 allow、deny 或 answer')
    if (behavior === 'answer' && (typeof message !== 'string' || message.trim() === '')) {
      throw new Error('回答卡片需要一个答案')
    }
    return client.respondToCard(sessionRef, requestId, behavior, message)
  }

  // Stop 走基座的 interrupt；没有正在跑的回合就如实报告。
  const cancelTurn = async ({ roomId } = {}) => {
    try {
      const list = await rooms()
      const room = list.find(item => item.id === roomId)
      if (room?.busyRef === undefined || room.busyRef === null) {
        return { cancelled: false, reason: '当前没有正在跑的回合' }
      }
      await client.interruptBot(room.busyRef, { threadId: room.sessionRef })
      return { cancelled: true }
    } catch (error) {
      return { cancelled: false, reason: String(error?.message ?? error) }
    }
  }

  // 基座交回的三件事只有这一份解析：沙箱开关、能力报告（没有就是 null）、实际后端。
  const baseFactsOf = base => ({
    // 沙箱是显式事实：on / off（`LODGE_SANDBOX=off` 或平台不支持时是 off）。
    sandbox: typeof base?.box === 'string' ? base.box : 'unknown',
    // 报告的新鲜度由基座判（后端不符时基座自己交 null）；这里只做形状归一。
    capabilities: base?.sandbox_capabilities !== null && typeof base?.sandbox_capabilities === 'object'
      ? base.sandbox_capabilities
      : null,
    sandboxBackend: typeof base?.sandbox_backend === 'string' ? base.sandbox_backend : null,
    // 这台平台默认的沙箱档位：旧基座没有这一项，按严格档读（旧基座只在 macOS 用过）。
    sandboxProfile: typeof base?.sandbox_profile === 'string' ? base.sandbox_profile : null,
  })

  // 就绪事实只有这一份：和后台握手一次（配置 + 受控 git 端点），缓存成三态。
  // ok 以外的两种都是部署/连接事实，调用方据此在建房、开回合之前就停下并说清原因。
  //   ok         后台在线，且能力齐全
  //   outdated   后台比应用旧（缺端点）——更新并重启才能继续
  //   unreachable 没连上——先确认它在运行
  // 30 秒后重新握一次：后台刚重启过时，房间不必跟着 Lodge 重启。
  const READINESS_TTL_MS = 30_000
  let readinessCache = null
  const readiness = async ({ refresh = false } = {}) => {
    if (refresh !== true && readinessCache !== null && Date.now() - readinessCache.at < READINESS_TTL_MS) {
      return readinessCache
    }
    const at = Date.now()
    let config = null
    try {
      config = await client.config()
    } catch (error) {
      readinessCache = { state: 'unreachable', at, detail: String(error?.message ?? error) }
      return readinessCache
    }
    const git = typeof client.sandboxGitState === 'function' ? await client.sandboxGitState() : 'ok'
    if (git === 'outdated' || git === 'unreachable') {
      readinessCache = { state: git, at, skillsLibrary: config?.features?.skillsLibrary === true, detail: git === 'outdated' ? '缺受控 git 端点' : '受控 git 没有响应' }
      return readinessCache
    }
    // 沙箱开没开、这台机器的保护检查过没有，都是基座的显式事实：
    // 工作室建房和交方案前就要读到同一份，不从声明的策略反推。
    let facts = { sandbox: 'unknown', capabilities: null, sandboxBackend: null }
    if (typeof client.health === 'function') {
      try {
        facts = baseFactsOf(await client.health())
      } catch {
        facts = { sandbox: 'unknown', capabilities: null, sandboxBackend: null }
      }
    }
    readinessCache = {
      state: 'ok',
      at,
      skillsLibrary: config?.features?.skillsLibrary === true,
      sandbox: facts.sandbox,
      capabilities: facts.capabilities,
      sandboxBackend: facts.sandboxBackend,
      sandboxProfile: facts.sandboxProfile,
    }
    return readinessCache
  }

  // 兼容旧调用方：特性开关从同一份就绪事实派生，不再单独探一次。
  const features = async () => {
    const ready = await readiness()
    return {
      skillsLibrary: ready.skillsLibrary === true,
      sandboxGit: ready.state !== 'outdated',
    }
  }

  // 能力事实只从基座快照读；这里只放适配层自己的东西。
  // 续跑是每台引擎的画像事实（`resume` / `resumeArgs`），不再在这张表里写一份。
  const capabilities = () => ({
    streaming: true,
    approvals: true,
    structuredOutput: true,
    subagents: false,
    cancel: true,
    provisioning: true,
    mentions: true,
    holds: true,
    mcp: true,
    // 定时/事件触发归基座 routines/webhooks；适配层尚未接线。
    schedules: false,
  })

  const health = async () => {
    try {
      // 基座自己的 health 给出能力；旧基座没有这一项，返回空数组，不猜。
      const [bootstrap, base] = await Promise.all([
        client.bootstrap(),
        typeof client.health === 'function' ? client.health().catch(() => null) : null,
      ])
      return {
        ok: true,
        rooms: (bootstrap.groups ?? []).length,
        networkModes: Array.isArray(base?.network_modes) ? base.network_modes : [],
        ...baseFactsOf(base),
      }
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) }
    }
  }

  // 产品只认引擎：没点名时用基座默认 bot 的引擎，其次用第一台能用的引擎。
  // 模型是引擎自己的事，这里不选、不看、不带。
  const defaultEngineSelection = async () => {
    const bootstrap = await client.bootstrap()
    const bot = (bootstrap.bots ?? []).find(item => item.hidden !== true && typeof item.engine === 'string' && item.engine !== '')
    if (typeof bot?.engine === 'string' && bot.engine !== '') return { instanceId: bot.engine }
    const pick = async () => {
      const list = await instances().catch(() => [])
      const ready = list.find(item => item.available === true && item.authenticated !== false)
      return ready === undefined ? null : { instanceId: ready.id }
    }
    const first = await pick()
    if (first !== null) return first
    await probe().catch(() => [])
    const second = await pick()
    if (second !== null) return second
    throw new Error('还没有可用的 Agent；先安装或登录一个。')
  }

  const ENGINE_ALIASES = {
    'claude-cli': 'claude',
    claude: 'claude',
    'codex-cli': 'codex',
    codex: 'codex',
    'grok-cli': 'grokAgent',
    grok: 'grokAgent',
    'kimi-cli': 'kimiAgent',
    'qwen-cli': 'qwenAgent',
    'deepseek-cli': 'deepseekAgent',
    'pi-cli': 'piAgent',
    pi: 'piAgent',
    'gemini-cli': 'antigravityAgent',
  }

  // 基座的一份实例记录映射成 Lodge 的形状；列表和检查共用这一份。
  const toInstance = item => ({
    id: item.instanceId,
    engine: item.driverKind,
    name: item.displayName ?? item.instanceId,
    available: item.snapshot?.state === 'available',
    // unknown：找到了命令但还没检查过。列表不替用户执行程序，也不把没验过的东西说成可用。
    state: item.snapshot?.state ?? 'unknown',
    reason: item.snapshot?.reason ?? '',
    // 基座已经探测过登录；undefined 表示这个驱动没有这项信息，不当成“已登录”。
    authenticated: item.snapshot?.authenticated === true ? true : item.snapshot?.authenticated,
    capabilities: item.capabilities ?? {},
    login: item.login ?? null,
    // 诊断页要回答“装的是哪个、在哪、什么时候检查过”。
    ...(typeof item.version === 'string' && item.version !== '' ? { version: item.version } : {}),
    ...(typeof item.binary === 'string' && item.binary !== '' ? { binary: item.binary } : {}),
    ...(item.snapshot?.checkedAt === undefined ? {} : { checkedAt: item.snapshot.checkedAt }),
    // 最近一次跑通的回合是这台引擎在边界里能起来的证据；自检和席位选择读同一份事实。
    ...(item.snapshot?.lastTurn === undefined ? {} : { lastTurn: item.snapshot.lastTurn }),
  })

  // 产品清单只列本机找到的：没装的不进列表，也不冒充“不可用”。
  const visible = list => list.filter(item => item.state !== 'unavailable')
  const instances = async () => {
    const page = await client.instances()
    return visible((page?.instances ?? []).map(toInstance))
  }

  // 只在真的要用某台引擎时开口检查：探针会执行用户机器上的命令，不能拿列表触发。
  const probe = async (kinds = []) => {
    if (typeof client.probeInstances !== 'function') return instances()
    const page = await client.probeInstances(kinds)
    return visible((page?.instances ?? []).map(toInstance))
  }

  // 图片能力只在这台引擎真要接图片时验：让模型看一张已知颜色的图。
  // 结果由基座写回能力事实；调用方随后刷新 instances 即可读到。
  const probeVision = async kind => {
    if (typeof client.probeVision !== 'function') return null
    const page = await client.probeVision(kind)
    if (page?.error !== undefined) throw new Error(page.error)
    return page?.instance === undefined ? null : toInstance(page.instance)
  }

  // 自动注册：只对一台还没接驱动的 Agent 跑一次冒烟，画像写进用户目录；返回这台的最新事实。
  const register = async ({ id = '', path = null } = {}) => {
    if (typeof client.registerInstance !== 'function') {
      throw new Error('这台基座还没有注册入口；升级基座后再试')
    }
    const page = await client.registerInstance({
      ...(typeof id === 'string' && id.trim() !== '' ? { id: id.trim() } : {}),
      ...(typeof path === 'string' && path.trim() !== '' ? { path: path.trim() } : {}),
    })
    if (page?.error !== undefined) throw new Error(page.error)
    const instance = page?.instance
    return instance === undefined ? instances() : [toInstance(instance), ...(await instances()).filter(item => item.id !== toInstance(instance).id)]
  }

  // 发现即可登记：第一次真的要用一台还没接的引擎时，跑一次注册冒烟。
  // 列表本身不执行程序；只有这台被点名/选中时才做。
  const ensureEngine = async requested => {
    const wanted = ENGINE_ALIASES[requested] ?? requested
    const list = await instances().catch(() => [])
    const found = list.find(item => item.id === requested || item.engine === wanted)
    if (found === undefined) return { error: `${requested} 不在本机` }
    if (found.state === 'available') return { instance: found }
    if (found.state === 'unknown') {
      const probed = await probe([found.id]).catch(() => [])
      const next = probed.find(item => item.id === found.id)
      return next?.state === 'available'
        ? { instance: next }
        : { error: next?.reason || `${requested} 检查后仍不可用` }
    }
    if (found.state === 'unsupported') {
      try {
        const fresh = await register({ id: found.id })
        const next = fresh.find(item => item.id === found.id)
        return next?.state === 'available'
          ? { instance: next }
          : { error: next?.reason || `${requested} 登记后仍不可用` }
      } catch (error) {
        return { error: String(error?.message ?? error) }
      }
    }
    return { error: found.reason || `${requested} 现在不可用` }
  }

  // 成员只声明引擎；绑定到基座可用的具体 instance。模型不在这里：那是引擎自己的身体。
  const resolveMemberEngine = async requested => {
    if (typeof requested !== 'string' || requested === '') {
      const selection = await defaultEngineSelection()
      return { selection, engine: selection.instanceId, requested: '', fallback: false, reason: '' }
    }
    const wanted = ENGINE_ALIASES[requested] ?? requested
    let list = []
    try {
      list = (await client.instances())?.instances ?? []
    } catch {
      list = []
    }
    const instance = list.find(item => (
      item?.snapshot?.state === 'available' &&
      (item.instanceId === requested || item.driverKind === wanted)
    ))
    if (instance !== undefined) {
      return {
        selection: { instanceId: instance.instanceId },
        engine: instance.instanceId,
        requested,
        fallback: false,
        reason: '',
        capabilities: instance.capabilities ?? {},
      }
    }
    // 点名的引擎还没接：第一次真的要用时自动登记，再绑定；不拿别的引擎顶上。
    const unavailable = list.find(item => item.instanceId === requested || item.driverKind === wanted)
    if (unavailable !== undefined) {
      const ensured = await ensureEngine(unavailable.instanceId)
      if (ensured.error === undefined) {
        return {
          selection: { instanceId: ensured.instance.instanceId },
          engine: ensured.instance.instanceId,
          requested,
          fallback: false,
          reason: '',
          capabilities: ensured.instance.capabilities ?? {},
        }
      }
      return { error: `${requested} 现在不可用：${ensured.error.slice(0, 180)}` }
    }
    return { error: `${requested} 现在不可用` }
  }

  // 一回合的授权只有一个对象（工具面、副本读写、MCP、预算、档位、网络、审批）。
  // 适配层只做透传，不再逐字段重建——字段漏一个就是一次静默失效。
  const leaseSettings = (lease, extra = {}) => ({
    ...extra,
    ...(lease !== null && typeof lease === 'object' && !Array.isArray(lease) ? { lease } : {}),
  })

  const createMemberBot = async ({ name, soul, description, cwd = '', lease = null, engine }) => {
    const resolved = await resolveMemberEngine(engine)
    if (resolved.error !== undefined) throw new Error(resolved.error)
    const selection = resolved.selection
    const settings = leaseSettings(lease, {
      ...(typeof soul === 'string' && soul !== '' ? { soul } : {}),
      ...(typeof description === 'string' && description !== '' ? { description } : {}),
      // 工作副本跟着成员走：房间群聊可能被几个人共用，不能拿其中一个人的目录当所有人的 cwd。
      ...(typeof cwd === 'string' && cwd !== '' ? { cwd } : {}),
    })
    // 只点名引擎（实例 id）：模型是基座的内部事实，由它从这台引擎的画像里补。
    // 归属跟着成员走：基座回收只删本实例确认死亡的资源，不靠名字和路径猜。
    const created = await client.createBot({
      name,
      engine: selection.instanceId,
      settings,
      ...(instanceId === '' ? {} : { lodge: { instance: instanceId } }),
    })
    const bot = created?.bot ?? created
    if (typeof bot?.id !== 'string') throw new Error('基座没有返回 bot')
    return {
      id: bot.id,
      name: bot.name,
      threadId: typeof bot.threadId === 'string' ? bot.threadId : null,
      engine: selection.instanceId,
      requestedEngine: resolved.requested,
      fallback: resolved.fallback,
      reason: resolved.reason,
      capabilities: resolved.capabilities ?? {},
    }
  }

  // 原地换身体：基座支持在同一个 bot/thread 上换引擎和设定，历史不用重开。
  // 只有点名了引擎才带 engine；只改授权/说明时不动它。模型由基座补。
  const patchMemberBot = async (botId, { soul, description, lease = null, engine = null }) => {
    const named = typeof engine === 'string' && engine !== ''
    const body = await client.patchBot(botId, leaseSettings(lease, {
      ...(typeof soul === 'string' && soul !== '' ? { soul } : {}),
      ...(typeof description === 'string' && description !== '' ? { description } : {}),
      ...(named ? { engine } : {}),
    }))
    const bot = body?.bot ?? body
    return {
      id: bot?.id ?? botId,
      threadId: typeof bot?.threadId === 'string' ? bot.threadId : null,
      engine: named ? engine : null,
    }
  }

  const setBotSkills = async (botId, skills) => {
    const body = await client.setBotSkills(botId, skills)
    return { ok: true, assignedSkills: Array.isArray(body?.assignedSkills) ? body.assignedSkills : skills }
  }

  const updateRoomMembers = async (roomId, members) => {
    await client.patchGroup(roomId, { memberIds: members })
    return { ok: true }
  }

  const markRoomRead = async roomId => {
    await client.patchGroup(roomId, { unread: false })
    return { ok: true }
  }

  const setRoomHold = async (roomId, memberRef, held) => {
    await client.setGroupHold(roomId, memberRef, held)
    return { ok: true }
  }

  // 群聊默认不唤醒任何成员；只有被 @ 的成员才加载。工作室和聊天室都用这一种总线。
  const setRoomMentions = async roomId => {
    await client.patchGroup(roomId, { defaultResponder: { kind: 'mentions' } })
    return { ok: true }
  }

  // 两种房型都由系统点名；成员回复里的 @ 不决定下一棒。
  const createRoom = async ({ name, goal, bulletin, members, cwd, leadId, autoRoute = false, responder, followMentions = false }) => {
    const created = await client.createGroup({
      name,
      memberIds: members,
      ...(instanceId === '' ? {} : { lodge: { instance: instanceId } }),
    })
    const group = created?.group ?? created
    if (typeof group?.id !== 'string' || typeof group?.threadId !== 'string') throw new Error('基座没有返回群')
    try {
      await client.setupGroup(group.id, {
        action: 'complete',
        cwd,
        bulletin: bulletin ?? goal,
        defaultResponder: responder ?? (autoRoute
          ? { kind: 'auto', fallbackBotId: leadId }
          : { kind: 'member', botId: leadId }),
        followMentions,
      })
      await client.patchGroupTask(group.id, group.threadId, { title: goal })
    } catch (error) {
      try {
        await client.deleteGroup(group.id)
      } catch {}
      throw error
    }
    return { id: group.id, sessionRef: group.threadId }
  }

  // strict 给“删房/删成员”这类要担保结果的路径用：404 视为已经不在了，其他错误照实抛出。
  const deleteMemberBot = async (botId, { strict = false } = {}) => {
    traceRetire('engine.bot', { id: botId })
    try {
      await client.deleteBot(botId)
    } catch (error) {
      if (strict === true && !/base 404 /.test(String(error?.message ?? ''))) throw error
    }
  }

  // 读边界发现越界时，当场叫停这位成员；不是在房间层取消整轮。
  const interruptBot = async (botId, body = {}) => {
    if (typeof botId !== 'string' || botId === '') return { ok: false, error: '没有这个成员' }
    if (typeof client.interruptBot !== 'function') return { ok: false, error: '这个基座不支持叫停成员' }
    return client.interruptBot(botId, body)
  }

  const deleteRoom = async (roomId, { strict = false } = {}) => {
    traceRetire('engine.group', { id: roomId })
    try {
      await client.deleteGroup(roomId)
    } catch (error) {
      if (strict === true && !/base 404 /.test(String(error?.message ?? ''))) throw error
    }
  }

  // sessionRefs：成员的私有房间线程（盲评、并行派发）。这些线程只该把权限卡和回合结果送进来，
  // 文字仍留在私有线程里，不投进房间时间线。
  // 到基座只有一条 SSE：整条火线一次解析，按线程扇出给房间和成员。
  // 以前每间房、每条成员线程各开一条连接、各自从 0 重放并把整条火线解析一遍；
  // 房间一多，同一帧就被解析 N 次，重连和去重也在 N 条流上各算一次。
  const hub = { controller: null, subs: new Map(), nextId: 1, sinceAtStart: null }
  // 正在跑的回合：回合事件是基座的事实；群上的 working 标记只覆盖群线程，不覆盖成员的 bot 线程。
  const runningBots = new Set()
  const broadcastState = state => {
    for (const sub of hub.subs.values()) {
      try {
        sub.onState(state)
      } catch (error) {
        sub.onFrameError({ kind: 'handler', error: String(error?.message ?? error) })
      }
    }
  }
  const routeFrame = frame => {
    if (frame.kind === 'runtime' && typeof frame.event?.botId === 'string') {
      if (frame.event.type === 'turn.started') runningBots.add(frame.event.botId)
      if (frame.event.type === 'turn.completed') runningBots.delete(frame.event.botId)
    }
    // “这帧属于哪个线程”只有一份规则（shared/base-contract.js），基座按同一份过滤。
    const thread = frameThread(frame)
    for (const sub of hub.subs.values()) {
      // 没有线程的帧（例如 hello 已在传输层处理）只送给订阅了空集合的；有线程的按集合扇出。
      if (thread !== null && !sub.threads.has(thread)) continue
      try {
        sub.onFrame(frame)
      } catch (error) {
        sub.onFrameError({ kind: 'handler', error: String(error?.message ?? error), frame })
      }
    }
  }
  // 订阅了哪些线程，就让基座只送哪些线程的帧：房间一多，整条火线的解析量按房间数放大。
  const hubThreads = () => {
    const all = new Set()
    for (const sub of hub.subs.values()) for (const thread of sub.threads) all.add(thread)
    return [...all].sort()
  }
  let hubThreadsKey = ''
  let hubTimer = null
  const ensureHub = () => {
    const threads = hubThreads()
    const key = threads.join(',')
    if (hub.controller !== null && key === hubThreadsKey) return
    // 线程集合变了（房间挂上/摘下）：带着游标重开一条，基座按新集合过滤。
    // 合并 150 毫秒内的多次变化：开机时几间房一起挂上来，不该开几条再关几条。
    if (hub.controller !== null && hubTimer !== null) return
    if (hub.controller === null && hubTimer !== null) return
    hubTimer = setTimeout(() => {
      hubTimer = null
      const next = hubThreads()
      const nextKey = next.join(',')
      if (hub.controller !== null && nextKey === hubThreadsKey) return
      hub.controller?.abort()
      hub.controller = null
      openHub(next, nextKey)
    }, 150)
    hubTimer.unref?.()
  }
  const openHub = (threads, key) => {
    hub.controller = new AbortController()
    hubThreadsKey = key
    hub.sinceAtStart = cursor?.read?.() ?? null
    void client.watchEvents({
      signal: hub.controller.signal,
      since: hub.sinceAtStart,
      threads: threads.length === 0 ? null : threads,
      onCursor: id => cursor?.remember?.(id),
      onHello: hello => {
        if (hello?.resumed === true) return
        if (hub.sinceAtStart === null) return
        // 流断过：这一段的 turn.started/completed 可能没看到，不能让旧的“在跑”一直挂着。
        runningBots.clear()
        // 同一次重连会被每个订阅各报一回；缺口是连接的事，给它一个身份，
        // 房间记录里就只留一条（hello 的游标每次连接都不同）。认不出来就不去重。
        const cursor = typeof hello?.cursor === 'string' && hello.cursor !== '' ? hello.cursor : null
        const gapId = cursor === null ? null : `base.gap:${cursor}`
        for (const sub of hub.subs.values()) {
          try {
            sub.onGap?.({ reason: 'resumed:false', gapId })
          } catch {}
        }
      },
      onState: state => broadcastState(state),
      onFrameError: error => {
        for (const sub of hub.subs.values()) {
          try {
            sub.onFrameError(error)
          } catch {}
        }
      },
      onFrame: frame => routeFrame(frame),
    })
  }
  const stopHubIfIdle = () => {
    if (hub.subs.size > 0 || hub.controller === null) return
    hub.controller.abort()
    hub.controller = null
    hub.sinceAtStart = null
    hubThreadsKey = ''
    if (hubTimer !== null) {
      clearTimeout(hubTimer)
      hubTimer = null
    }
  }

  const subscribe = ({ roomId, sessionRef, sessionRefs = [], onEvent = () => {}, onState = () => {}, onGap = null }) => {
    const privateRefs = new Set(sessionRefs.filter(ref => typeof ref === 'string' && ref !== '' && ref !== sessionRef))
    const threads = new Set([sessionRef, ...privateRefs].filter(ref => typeof ref === 'string' && ref !== ''))
    const onFrameError = ({ kind, error, data }) => {
      onEvent({ type: RUNTIME_EVENT.error, kind, error, data: data ?? '', roomId })
    }
    // 帧 → 业务事件的那一步仍然只属于这个订阅：它知道自己的线程、房号和成员名。
    const onFrame = frame => {
      if (frame.kind === 'runtime') {
        const event = frame.event
        // 心跳也要从成员的私有线程来：监督面看的是每个回合，不是只有群线程。
        if (event?.type === 'turn.heartbeat' && event.heartbeat !== undefined
          && (event.threadId === sessionRef || privateRefs.has(event.threadId))) {
          onEvent({
            type: RUNTIME_EVENT.heartbeat,
            roomId,
            sessionRef: event.threadId,
            turnId: event.turnId ?? '',
            // 群线程的心跳也要说清是谁在跑：工作室的成员回合就发生在群线程里。
            memberRef: typeof event.botId === 'string' ? event.botId : '',
            heartbeat: event.heartbeat,
            at: Date.now(),
          })
          return
        }
        if (event?.threadId !== sessionRef) return
        if (event.type === 'content.delta' && event.streamKind === 'assistant_text' && typeof event.delta === 'string' && event.delta !== '') {
          onEvent({ type: RUNTIME_EVENT.delta, sessionRef, turnId: event.turnId ?? '', delta: event.delta, at: Date.now() })
        }
        return
      }
      if (frame.kind === 'message') {
        const isPrivate = privateRefs.has(frame.threadId)
        if (!isPrivate && frame.threadId !== sessionRef) return
        const message = normalizeMessage(frame.message, responderNameFor(frame.threadId))
        if (message !== null) {
          // 私有线程要带上它自己的线程号：权限卡必须在收到它的那条线程上回答。
          onEvent({ type: RUNTIME_EVENT.message, message, ...(isPrivate ? { private: true, sessionRef: frame.threadId } : {}) })
        }
        return
      }
      if (frame.kind === 'group' && frame.group?.id === roomId) {
        onEvent({ type: RUNTIME_EVENT.room, room: normalizeRoom(frame.group, responderNameFor(frame.group.threadId), runningBots) })
      }
    }
    const id = hub.nextId
    hub.nextId += 1
    hub.subs.set(id, { threads, onFrame, onState, onGap, onFrameError })
    ensureHub()
    return () => {
      hub.subs.delete(id)
      stopHubIfIdle()
    }
  }

  // 基座 MCP 注册表：Lodge 自己的 Planner 工具面也按外部 MCP server 注册，
  // 只有拿到名字的成员才会加载。
  const mcp = {
    list: () => client.mcpServers(),
    create: payload => client.createMcpServer(payload),
    update: (name, payload) => client.updateMcpServer(name, payload),
    patch: (name, payload) => client.patchMcpServer(name, payload),
    remove: name => client.deleteMcpServer(name),
  }

  return {
    rooms,
    history,
    instances,
    probe,
    probeVision,
    // 发现即可登记：第一次真的要用时，没接的引擎先登记；业务只问结果。
    ensureEngine,
    // 在真实边界里跑一个最小回合：起不来就不该占席位。由适配层提供，
    // 业务只问结果；测试里的假引擎没有这一项，自然不会触发。
    selfCheck: instance => runSandboxSelfCheck({
      engine: { createMemberBot, createRoom, sendTurn, history, deleteRoom, deleteMemberBot },
      instance,
    }),
    register,
    sendTurn,
    steerRoomQueue,
    cancelRoomQueue,
    answerCard,
    cancelTurn,
    capabilities,
    readiness,
    features,
    health,
    createMemberBot,
    patchMemberBot,
    setBotSkills,
    createRoom,
    updateRoomMembers,
    setRoomMentions,
    setRoomHold,
    markRoomRead,
    deleteMemberBot,
    interruptBot,
    deleteRoom,
    subscribe,
    mcp,
  }
}
