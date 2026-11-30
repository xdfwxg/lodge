import { createBaseClient } from './base.js'
import { traceRetire } from './crew/retire-trace.js'
import { RUNTIME_EVENT } from './crew/runtime-port.js'
import { actionForTool } from '../shared/tool-action.js'
import { frameThread } from '../shared/base-contract.js'

// Engine 适配器：把具体基座翻译成 crew 的 runtime 端口与规范化事件。
// 这是 Lodge 与基座之间唯一的 HTTP/词汇边界。基座冻结：不改基座本体；
// 新能力先加到 crew/runtime-port.js，再由这里适配。以后换自己的 runtime，
// 实现同一份端口并跑同一组契约测试即可。
const normalizeRoom = (group, responderName) => ({
  id: group.id,
  name: group.name,
  sessionRef: group.threadId,
  goal: group.tasks?.[0]?.title ?? group.bulletin ?? group.name ?? '',
  working: group.working === true,
  busyRef: typeof group.busyBotId === 'string' ? group.busyBotId : null,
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
})

const normalizeActivity = (label, responderName) => (
  responderName === '' ? label : label.split(`${responderName}'s `).join('').split(responderName).join('执行')
)

// 语义动作的映射在 shared/tool-action.js；适配器只负责协议转换。

const normalizeMessage = (raw, responderName) => {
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
    return {
      ...common,
      kind: 'turn',
      turn: {
        turnId: digest.turnId,
        at: digest.at ?? raw.at ?? common.at,
        durationMs: digest.durationMs,
        reply: digest.reply ?? '',
        // 终态是基座的事实，Lodge 只读：stopped/failed 的回合不是交付结果。
        ...(typeof digest.stopReason === 'string' && digest.stopReason !== '' ? { stopReason: digest.stopReason } : {}),
        toolCalls: digest.toolCalls,
        tools: digest.tools ?? [],
        usage: digest.usage,
        // 引擎自己报的模型（有就带）：房间拿它核对“写着的”和“实际跑的”。
        ...(typeof digest.model === 'string' && digest.model !== '' ? { model: digest.model } : {}),
        hookCoverage: digest.hookCoverage,
        // 平台实际落下去的边界：随回合事实一起进房间，复核员能看到它。
        ...(digest.grant === undefined ? {} : { grant: digest.grant }),
        // 回合回执：生效的租约、工具调用、判定提交。业务读这一份，不拼活动文本。
        ...(digest.receipt === undefined ? {} : { receipt: digest.receipt }),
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
export const createEngine = ({ client = createBaseClient(), cursor = null } = {}) => {
  const responderNames = new Map()
  const responderNameFor = sessionRef => responderNames.get(sessionRef) ?? ''

  const rooms = async () => {
    const bootstrap = await client.bootstrap()
    const responders = bootstrap.bots ?? []
    const list = (bootstrap.groups ?? []).map(group => {
      const responderId = group.defaultResponder?.botId ?? group.memberIds?.[0] ?? ''
      const responderName = responders.find(item => item.id === responderId)?.name ?? ''
      if (typeof group.threadId === 'string') responderNames.set(group.threadId, responderName)
      return normalizeRoom(group, responderName)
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

  const sendTurn = async ({ roomId, text, sendId, mentions = [] }) => {
    const body = await client.sendGroupMessage(roomId, text, { sendId, mentions })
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

  // 基座特性开关是数据，不是端口常量；打开技能库后 Lodge 才能挂技能。
  const features = async () => {
    try {
      const config = await client.config()
      return {
        skillsLibrary: config?.features?.skillsLibrary === true,
      }
    } catch {
      return { skillsLibrary: false }
    }
  }

  const capabilities = () => ({
    resume: false,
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
      }
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) }
    }
  }

  const defaultModelSelection = async () => {
    const override = process.env.CREW_MODEL_INSTANCE && process.env.CREW_MODEL
      ? { instanceId: process.env.CREW_MODEL_INSTANCE, model: process.env.CREW_MODEL }
      : null
    const bootstrap = await client.bootstrap()
    const bot = (bootstrap.bots ?? []).find(item => item.hidden !== true && item.modelSelection)
    if (override !== null) {
      // 显式设置的运维开关要赢；基座默认 bot 只在没设的时候生效。
      // 两者不一致必须说出来，否则一次对照会静默跑在别的模型上。
      if (bot?.modelSelection
        && (bot.modelSelection.instanceId !== override.instanceId || bot.modelSelection.model !== override.model)) {
        console.warn(`[lodge] CREW_MODEL_INSTANCE 覆盖基座默认模型：${bot.modelSelection.instanceId}/${bot.modelSelection.model} → ${override.instanceId}/${override.model}`)
      }
      return override
    }
    if (bot?.modelSelection) return bot.modelSelection
    // 要有身体才谈得上默认模型：没检查过的引擎在这一刻检查一次（列表本身从不执行程序）。
    const pick = async () => {
      const list = await instances().catch(() => [])
      const ready = list.find(item => item.available === true && item.authenticated !== false)
      return ready === undefined ? null : { instanceId: ready.id, model: ready.models?.default ?? '' }
    }
    const first = await pick()
    if (first !== null) return first
    await probe().catch(() => [])
    const second = await pick()
    if (second !== null) return second
    throw new Error('还没有可用的模型；先在 Agent 里配置一个。')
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
    models: item.models ?? { default: '', options: [] },
    capabilities: item.capabilities ?? {},
    login: item.login ?? null,
    // 诊断页要回答“装的是哪个、在哪、什么时候检查过”。
    ...(typeof item.version === 'string' && item.version !== '' ? { version: item.version } : {}),
    ...(typeof item.binary === 'string' && item.binary !== '' ? { binary: item.binary } : {}),
    ...(item.snapshot?.checkedAt === undefined ? {} : { checkedAt: item.snapshot.checkedAt }),
  })

  const instances = async () => {
    const page = await client.instances()
    return (page?.instances ?? []).map(toInstance)
  }

  // 只在真的要用某台引擎时开口检查：探针会执行用户机器上的命令，不能拿列表触发。
  const probe = async (kinds = []) => {
    if (typeof client.probeInstances !== 'function') return instances()
    const page = await client.probeInstances(kinds)
    return (page?.instances ?? []).map(toInstance)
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

  // 成员声明的是引擎类别；绑定到基座可用的具体 instance/model，找不到才显式降级。
  const resolveMemberEngine = async (requested, requestedModel = '') => {
    if (typeof requested !== 'string' || requested === '') {
      const selection = await defaultModelSelection()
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
    const offered = Array.isArray(instance?.models?.options) ? instance.models.options : []
    const defaultModel = instance?.models?.default || offered[0]?.id || ''
    const explicit = typeof requestedModel === 'string' ? requestedModel.trim() : ''
    // 模型由 CLI 自己配置的引擎（claude）列不出可选模型：显式给的名字原样交给 CLI（`--model`），
    // 对不对由 CLI 当场说实话。以前把它当成“不在可选列表”，会悄悄换到别的引擎上——
    // 真房：按风险给 claude 派快的 deepseek-flash，验收员实际跑在了 pi 上，房间还写着 Claude Code。
    const cliModeled = instance?.models?.source === 'cli' || instance?.models?.fast === explicit
    const explicitOffered = explicit === '' || explicit === defaultModel ||
      offered.some(option => option?.id === explicit) || cliModeled
    if (instance !== undefined && explicit !== '' && !explicitOffered) {
      return defaultModel === ''
        ? {
          // 同一个引擎没有默认模型可用：如实说明，不换引擎。
          selection: { instanceId: instance.instanceId, model: '' },
          engine: instance.instanceId,
          requested,
          fallback: true,
          reason: `模型 ${explicit} 不在 ${requested} 的可选列表，且该引擎没有默认模型`,
        }
        : {
          selection: { instanceId: instance.instanceId, model: defaultModel },
          engine: instance.instanceId,
          requested,
          fallback: true,
          reason: `模型 ${explicit} 不在 ${requested} 的可选列表，已回退 ${defaultModel}`,
        }
    }
    const model = explicit || defaultModel
    // 可选模型为空的 CLI 引擎（例如 claude）用自己配置里的默认模型：空 model 是合法选择，
    // 驱动会省掉 --model，不由 Lodge 猜一个厂商模型名。
    if (instance !== undefined && (model !== '' || offered.length === 0)) {
      return {
        selection: { instanceId: instance.instanceId, model },
        engine: instance.instanceId,
        requested,
        fallback: false,
        reason: '',
        capabilities: instance.capabilities ?? {},
      }
    }
    const selection = await defaultModelSelection()
    const unavailable = list.find(item => item.instanceId === requested || item.driverKind === wanted)
    const detail = typeof unavailable?.snapshot?.reason === 'string' ? unavailable.snapshot.reason.trim() : ''
    return {
      selection,
      engine: selection.instanceId,
      requested,
      fallback: true,
      reason: detail === '' ? `${requested} 不可用` : `${requested} 不可用：${detail.slice(0, 180)}`,
    }
  }

  // 一回合的授权只有一个对象（工具面、副本读写、MCP、预算、档位、网络、审批）。
  // 适配层只做透传，不再逐字段重建——字段漏一个就是一次静默失效。
  const leaseSettings = (lease, extra = {}) => ({
    ...extra,
    ...(lease !== null && typeof lease === 'object' && !Array.isArray(lease) ? { lease } : {}),
  })

  const createMemberBot = async ({ name, soul, description, cwd = '', lease = null, engine, model }) => {
    const resolved = await resolveMemberEngine(engine, model)
    const selection = resolved.selection
    const settings = leaseSettings(lease, {
      ...(typeof soul === 'string' && soul !== '' ? { soul } : {}),
      ...(typeof description === 'string' && description !== '' ? { description } : {}),
      // 工作副本跟着成员走：房间群聊可能被几个人共用，不能拿其中一个人的目录当所有人的 cwd。
      ...(typeof cwd === 'string' && cwd !== '' ? { cwd } : {}),
    })
    const created = await client.createBot({ name, modelSelection: selection, settings })
    const bot = created?.bot ?? created
    if (typeof bot?.id !== 'string') throw new Error('基座没有返回 bot')
    return {
      id: bot.id,
      name: bot.name,
      threadId: typeof bot.threadId === 'string' ? bot.threadId : null,
      engine: selection.instanceId,
      model: selection.model,
      requestedEngine: resolved.requested,
      fallback: resolved.fallback,
      reason: resolved.reason,
      capabilities: resolved.capabilities ?? {},
    }
  }

  // 原地换身体：基座支持在同一个 bot/thread 上换模型和设定，历史不用重开。
  const patchMemberBot = async (botId, { soul, description, lease = null, modelSelection }) => {
    const body = await client.patchBot(botId, leaseSettings(lease, {
      ...(typeof soul === 'string' && soul !== '' ? { soul } : {}),
      ...(typeof description === 'string' && description !== '' ? { description } : {}),
      modelSelection,
    }))
    const bot = body?.bot ?? body
    return {
      id: bot?.id ?? botId,
      threadId: typeof bot?.threadId === 'string' ? bot.threadId : null,
      engine: bot?.modelSelection?.instanceId ?? null,
      model: bot?.modelSelection?.model ?? null,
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
    const created = await client.createGroup({ name, memberIds: members })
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
        onEvent({ type: RUNTIME_EVENT.room, room: normalizeRoom(frame.group, responderNameFor(frame.group.threadId)) })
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
    register,
    sendTurn,
    steerRoomQueue,
    cancelRoomQueue,
    answerCard,
    cancelTurn,
    capabilities,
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
