import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ROLES,
  ROLE_NAMES,
  createMatch,
  actorsOf,
  observationOf,
  applyAction,
  MAX_SPEECH_CHARS,
} from './rules.js'
import { buildSchedule, scoreboardOf, SERIES_GAMES } from './league.js'

export const MCP_SERVER_FILE = fileURLToPath(new URL('./mcp-server.mjs', import.meta.url))
export const DEFAULT_TURN_TIMEOUT_MS = 120_000
const NUDGE_TIMEOUT_MS = 30_000
const DEFAULT_POLL_MS = 250
const NUDGE_TEXT = '你上一回合没有提交必须的动作。请立刻调用当前回合要求的那一个裁判工具完成它；提交后简短结束，不要继续调用其他工具。'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const nowIso = () => new Date().toISOString()

export const werewolfLease = ({ serverName, timeoutMs = DEFAULT_TURN_TIMEOUT_MS, toolCalls = 12 }) => ({
  tools: { native: [], deny: [], contract: [] },
  work: { copy: 'read-write' },
  mcp: { servers: [serverName], auto: [serverName] },
  closure: { mode: 'none' },
  approval: 'auto',
  budget: { toolCalls, maxMs: timeoutMs },
  limits: { fileBytes: 64 * 1024 * 1024, processes: 16 },
  network: 'proxy',
  sites: [],
  denials: false,
})

const ROLE_RULES = {
  wolf: '你是狼人：夜里和狼队友一起选择击杀一名好人，白天隐藏身份、引导投票。狼队由存活狼人中席位号较小的那位执行击杀。',
  seer: '你是预言家：每夜可以查验一名存活玩家的身份，得知对方是不是狼人；白天凭信息引导好人投票。',
  witch: '你是女巫：解药和毒药各一瓶，同一夜只能用一瓶。解药可救狼人今晚击杀的玩家（不能救自己）；毒药可毒任意存活的其他玩家；也可以不用药。',
  villager: '你是村民：没有夜间技能，靠白天听到的发言和投票找出狼人。',
}

export const soulForSeat = ({ seat, seats, role, teammates = [] }) => {
  const lines = [
    `你正在参加一局 ${seats} 人狼人杀，你是 ${seat + 1} 号位（席位号从 1 开始）。`,
    `你的身份：${ROLE_NAMES[role]}（${role}）。${ROLE_RULES[role]}`,
    teammates.length > 0
      ? `你的狼队友：${teammates.map(item => `${item.seat + 1} 号位`).join('、')}。只有你们彼此知道身份。`
      : '',
    '',
    '全局规则：',
    '- 6 人局：2 狼人、预言家、女巫、2 村民。狼人全部出局则好人胜；存活狼人数不少于存活好人数则狼人胜。',
    '- 夜晚顺序：狼人击杀 → 预言家查验 → 女巫用药 → 天亮公布死者。',
    '- 白天：存活玩家按席位顺序各发言一次，然后所有存活玩家投票；得票最高且唯一者出局，平票无人出局，随后进入下一夜。',
    '',
    '行动方式：',
    '- 只能用裁判提供的 MCP 工具行动：wolf_observe 查看你此刻能看到的视角；wolf_speak 白天公开发言；wolf_wolf_speak 狼队频道；wolf_night 夜间动作；wolf_vote 白天投票。工具名可能带 mcp__…__ 前缀，按名字里的 wolf_ 部分认。',
    '- 提交动作只能用工具，普通回复不算。工具会立刻返回结果或错误；被拒绝时按提示在同一回合内修正。',
    '- 轮到你的提示会写清当前必须提交哪一个动作；提交后简短结束本回合，不要继续使用其他工具。',
    '- 不要尝试访问文件、网络或其他玩家；你只能看到 wolf_observe 给你的信息。',
  ]
  return lines.filter(line => line !== null).join('\n')
}

const agentAllowed = allowed => {
  if (allowed === null || allowed === undefined) return {}
  const out = {}
  if (allowed.wolf_night !== undefined) {
    out.wolf_night = {
      actions: [...allowed.wolf_night.actions],
      targets: allowed.wolf_night.targets.map(item => item + 1),
    }
  }
  if (allowed.wolf_vote !== undefined) {
    out.wolf_vote = { targets: allowed.wolf_vote.targets.map(item => item + 1) }
  }
  if (allowed.wolf_speak !== undefined) out.wolf_speak = { ...allowed.wolf_speak }
  return out
}

const turnInstruction = (state, actor, seats) => {
  const day = state.day
  const targetList = (list, empty = '没有') => (list.length > 0 ? list.map(item => `${item + 1} 号位`).join('、') : empty)
  if (state.phase === 'night_wolves') {
    const targets = actor.allowed.wolf_night.targets
    return `第 ${day} 夜，狼人行动。你是 ${actor.seat + 1} 号位。先用 wolf_observe 查看你的视角；可以用 wolf_wolf_speak 在狼队频道说一句（可选），然后必须调用 wolf_night，参数 action="kill"，target 填要击杀的好人席位号（可选：${targetList(targets)}）。提交后结束本回合。`
  }
  if (state.phase === 'night_seer') {
    const targets = actor.allowed.wolf_night.targets
    return `第 ${day} 夜，预言家行动。你是 ${actor.seat + 1} 号位。先用 wolf_observe 查看视角，然后必须调用 wolf_night，参数 action="check"，target 填要查验的存活玩家席位号（可选：${targetList(targets)}）。工具会返回查验结果。提交后结束本回合。`
  }
  if (state.phase === 'night_witch') {
    const allowed = actor.allowed.wolf_night
    return `第 ${day} 夜，女巫行动。你是 ${actor.seat + 1} 号位。先用 wolf_observe 查看狼人今晚的刀口和剩余药水，然后必须调用 wolf_night 提交一个动作（可选：${allowed.actions.join(' / ')}）：action="save" 使用解药；action="poison" 并填 target 毒一名其他存活玩家；action="pass" 不用药。提交后结束本回合。`
  }
  if (state.phase === 'day_speak') {
    return `第 ${day} 天白天，轮到你公开发言。你是 ${actor.seat + 1} 号位。先用 wolf_observe 查看最新存活、死亡和前面玩家的发言，然后必须调用 wolf_speak 提交你的公开发言（最多 ${MAX_SPEECH_CHARS} 字）。提交后结束本回合。`
  }
  const targets = actor.allowed.wolf_vote.targets
  return `第 ${day} 天白天，投票放逐。你是 ${actor.seat + 1} 号位。先用 wolf_observe 查看本局全部公开发言和投票记录，然后必须调用 wolf_vote，target 填要放逐的存活玩家席位号（可选：${targetList(targets)}）。提交后结束本回合。`
}

const presentEvent = event => ({
  type: event.type,
  public: event.public !== false,
  payload: event.payload ?? {},
})

const fallbackActionFor = (state, actor) => {
  if (state.phase === 'day_speak') return { type: 'wolf_speak', text: '', fallback: true }
  if (state.phase === 'day_vote') {
    const target = actor.allowed.wolf_vote.targets[0]
    return target === undefined ? null : { type: 'wolf_vote', target, fallback: true }
  }
  if (state.phase === 'night_witch') return { type: 'wolf_night', action: 'pass', fallback: true }
  if (state.phase === 'night_seer') {
    const target = actor.allowed.wolf_night.targets[0]
    return target === undefined ? null : { type: 'wolf_night', action: 'check', target, fallback: true }
  }
  const target = actor.allowed.wolf_night.targets[0]
  return target === undefined ? null : { type: 'wolf_night', action: 'kill', target, fallback: true }
}

const readActions = (seatDir, turnId) => {
  const file = join(seatDir, '.werewolf', 'actions.jsonl')
  if (!existsSync(file)) return []
  try {
    return readFileSync(file, 'utf8')
      .split('\n')
      .filter(line => line.trim() !== '')
      .map(line => { try { return JSON.parse(line) } catch { return null } })
      .filter(item => item !== null && item.turnId === turnId)
  } catch {
    return []
  }
}

const convertAction = action => {
  if (action.type === 'wolf_vote') return { type: 'wolf_vote', target: Number(action.target) - 1 }
  if (action.type === 'wolf_night') {
    const out = { type: 'wolf_night', action: action.action }
    if (action.target !== undefined && action.target !== null) out.target = Number(action.target) - 1
    return out
  }
  return { ...action }
}

export const createArenaRunner = ({
  engine,
  dataDir,
  workspaceRoot,
  turnTimeoutMs = DEFAULT_TURN_TIMEOUT_MS,
  pollMs = DEFAULT_POLL_MS,
  log = console.log,
  mcpServerFile = MCP_SERVER_FILE,
  seats = 6,
  games = SERIES_GAMES,
} = {}) => {
  if (engine === null || typeof engine !== 'object') throw new Error('缺少引擎端口')
  if (typeof dataDir !== 'string' || dataDir === '') throw new Error('缺少数据目录')
  if (typeof workspaceRoot !== 'string' || workspaceRoot === '') throw new Error('缺少工作目录')
  const archiveFile = join(dataDir, 'matches.json')
  mkdirSync(dataDir, { recursive: true })
  const loadArchive = () => {
    if (!existsSync(archiveFile)) return []
    try {
      const parsed = JSON.parse(readFileSync(archiveFile, 'utf8'))
      if (!Array.isArray(parsed)) return []
      return parsed.map(record => (
        record?.status === 'running'
          ? { ...record, status: 'failed', error: '服务重启，上一局未完成', scoredSeats: false }
          : record
      ))
    } catch {
      return []
    }
  }
  const archive = loadArchive()
  const persist = () => {
    const tmp = `${archiveFile}.tmp`
    writeFileSync(tmp, JSON.stringify(archive, null, 2))
    try {
      writeFileSync(archiveFile, readFileSync(tmp))
      rmSync(tmp, { force: true })
    } catch {
      // 保留 tmp 让下次写覆盖；归档失败不能反转对局。
    }
  }
  let active = null
  let engineCache = null
  let engineCacheAt = 0

  const discoverEngines = async ({ refresh = false } = {}) => {
    if (!refresh && engineCache !== null && Date.now() - engineCacheAt < 5_000) return engineCache
    let list = []
    try { list = await engine.instances() } catch { list = [] }
    let ready = list.filter(item => item?.available === true && item?.state !== 'unavailable')
    if (ready.length === 0 && typeof engine.probe === 'function') {
      const unknown = list.filter(item => item?.state === 'unknown').map(item => item.id)
      if (unknown.length > 0 || list.length === 0) {
        try {
          const probed = await engine.probe(unknown)
          ready = probed.filter(item => item?.available === true && item?.state !== 'unavailable')
        } catch {}
      }
    }
    engineCache = ready.map(item => ({
      id: item.id,
      name: typeof item.name === 'string' && item.name !== '' ? item.name : item.id,
      engine: item.engine ?? item.id,
      version: typeof item.version === 'string' ? item.version : '',
    }))
    engineCacheAt = Date.now()
    return engineCache
  }

  const ensureMcpServer = async ({ name, seatDir }) => {
    const config = {
      name,
      command: process.execPath,
      args: [mcpServerFile],
      enabled: true,
      gated: false,
      readRoots: [dirname(mcpServerFile)],
      env: { WEREWOLF_SEAT_DIR: seatDir },
    }
    let existing = null
    try {
      const listed = await engine.mcp.list()
      const servers = Array.isArray(listed) ? listed : listed?.servers ?? []
      existing = servers.find(server => server?.name === name) ?? null
    } catch {}
    if (existing !== null && typeof engine.mcp.update === 'function') {
      await engine.mcp.update(name, config)
    } else {
      if (existing !== null && typeof engine.mcp.remove === 'function') await engine.mcp.remove(name)
      await engine.mcp.create(config)
    }
    try {
      const listed = await engine.mcp.list()
      const servers = Array.isArray(listed) ? listed : listed?.servers ?? []
      const found = servers.find(server => server?.name === name)
      if (found?.enabled === false && typeof engine.mcp.patch === 'function') {
        await engine.mcp.patch(name, { enabled: true })
      }
    } catch {}
  }

  const appendEvent = (control, event) => {
    const saved = {
      seq: control.record.events.length + 1,
      at: Date.now(),
      ...presentEvent(event),
    }
    control.record.events.push(saved)
    return saved
  }

  const syncRecordState = control => {
    const state = control.state
    control.record.day = state.day
    control.record.phase = state.phase
    control.record.status = state.status === 'ended' ? 'ended' : 'running'
    control.record.winner = state.winner
    control.record.seats = state.players.map(player => ({ seat: player.seat, alive: player.alive }))
    control.record.roles = state.players.map(player => player.role)
  }

  const turnDigestsOf = messages => messages.filter(message => message?.kind === 'turn' && message.turn !== undefined)

  const waitForDigest = async ({ control, seatInfo, baseline, timeoutMs }) => {
    const startedAt = Date.now()
    while (Date.now() - startedAt < timeoutMs) {
      if (control.aborted) return { digest: null, timedOut: true, aborted: true }
      try {
        const page = await engine.history(seatInfo.group.sessionRef, { limit: 500 })
        const digests = turnDigestsOf(page?.messages ?? [])
        if (digests.length > baseline) return { digest: digests.at(-1), timedOut: false }
      } catch {}
      await sleep(pollMs)
    }
    try { await engine.interruptBot(seatInfo.bot.id, {}) } catch {}
    // 中断后给基座一点时间落终态；拿不到也按超时收口。
    const graceUntil = Date.now() + 5_000
    while (Date.now() < graceUntil) {
      try {
        const page = await engine.history(seatInfo.group.sessionRef, { limit: 500 })
        const digests = turnDigestsOf(page?.messages ?? [])
        if (digests.length > baseline) return { digest: digests.at(-1), timedOut: true }
      } catch {}
      await sleep(pollMs)
    }
    return { digest: null, timedOut: true }
  }

  const recordUsage = (control, seat, digest) => {
    if (digest === null || digest === undefined) return
    const turn = digest.turn ?? {}
    const usage = turn.usage ?? {}
    const entry = control.record.usage[seat]
    entry.turns += 1
    entry.input += Number(usage.input ?? 0)
    entry.output += Number(usage.output ?? 0)
    entry.durationMs += Number(turn.durationMs ?? 0)
    if (typeof turn.model === 'string' && turn.model !== '') {
      control.record.models = control.record.models ?? {}
      control.record.models[seat] = turn.model
    }
  }

  const ownSeatTurn = async ({ control, actor, instruction, turnId, timeoutMs = turnTimeoutMs }) => {
    const seat = actor.seat
    const seatInfo = control.seats.get(seat)
    const stateDir = join(seatInfo.seatDir, '.werewolf')
    mkdirSync(stateDir, { recursive: true })
    const turnFile = join(stateDir, 'turn.json')
    const actionsFile = join(stateDir, 'actions.jsonl')
    writeFileSync(actionsFile, '')
    writeFileSync(turnFile, JSON.stringify({
      turnId,
      seat: seat + 1,
      phase: control.state.phase,
      required: actor.required,
      tools: actor.tools,
      allowed: agentAllowed(actor.allowed),
      view: observationOf(control.state, seat),
      writtenAt: Date.now(),
    }))
    let baseline = 0
    try {
      const page = await engine.history(seatInfo.group.sessionRef, { limit: 500 })
      baseline = turnDigestsOf(page?.messages ?? []).length
    } catch {}
    let sendError = null
    try {
      await engine.sendTurn({ roomId: seatInfo.group.id, text: instruction, sendId: turnId })
    } catch (error) {
      sendError = error
    }
    const waited = sendError === null
      ? await waitForDigest({ control, seatInfo, baseline, timeoutMs })
      : { digest: null, timedOut: true }
    if (waited.timedOut) control.record.diagnostics[seat].timeouts += 1
    recordUsage(control, seat, waited.digest)
    const actions = readActions(seatInfo.seatDir, turnId)
    return {
      seat,
      turnId,
      digest: waited.digest,
      timedOut: waited.timedOut,
      sendError,
      actions,
      instruction,
    }
  }

  const applySeatActions = (control, actor, result, { allowFallback = true } = {}) => {
    const seat = actor.seat
    let accepted = 0
    let requiredSatisfied = false
    for (const raw of result.actions) {
      if (raw.type === 'wolf_observe' || raw.type === 'wolf_speak' && raw.text === '') continue
      const converted = convertAction(raw)
      const applied = applyAction(control.state, seat, converted)
      if (applied.ok !== true) {
        control.record.diagnostics[seat].violations += 1
        appendEvent(control, {
          type: 'action.rejected',
          public: false,
          payload: { day: control.state.day, phase: control.state.phase, seat, action: raw.type, reason: applied.error, turnId: result.turnId },
        })
        continue
      }
      accepted += 1
      if (raw.type === actor.required) requiredSatisfied = true
      control.state = applied.state
      for (const event of applied.events) appendEvent(control, event)
    }
    if (accepted === 0 && result.timedOut === true) {
      appendEvent(control, {
        type: 'turn.timeout',
        public: false,
        payload: { day: control.state.day, phase: control.state.phase, seat, turnId: result.turnId },
      })
    }
    if (requiredSatisfied) return true
    if (!allowFallback) return false
    const fallback = fallbackActionFor(control.state, actor)
    if (fallback === null) return false
    const applied = applyAction(control.state, seat, fallback)
    if (applied.ok !== true) {
      appendEvent(control, {
        type: 'action.rejected',
        public: false,
        payload: { day: control.state.day, phase: control.state.phase, seat, action: fallback.type, reason: applied.error, fallback: true },
      })
      return false
    }
    control.record.diagnostics[seat].fallbacks += 1
    appendEvent(control, {
      type: 'turn.fallback',
      public: false,
      payload: { day: control.state.day, phase: control.state.phase, seat, action: fallback.type, turnId: result.turnId },
    })
    control.state = applied.state
    for (const event of applied.events) appendEvent(control, event)
    return true
  }

  const runActor = async ({ control, actor, instruction }) => {
    let turnId = `${control.record.id}:${control.turnSeq++}`
    let result = await ownSeatTurn({ control, actor, instruction, turnId })
    // 动作可能在第一回合已经合法提交了一半（例如狼队频道已说、击杀未提交），先尝试应用；
    // 没有满足必需动作时催一次，再按确定性规则兜底。
    if (control.aborted) throw new Error('对局已停止')
    const hadRequired = result.actions.some(item => item.type === actor.required)
    if (!hadRequired) {
      // 先试应用已有动作（比如狼队频道），但允许失败后继续催。
      if (result.actions.length > 0) {
        const pending = applySeatActions(control, actor, result, { allowFallback: false })
        if (pending) return
      }
      if (result.timedOut || result.sendError !== null) {
        applySeatActions(control, actor, result, { allowFallback: true })
        return
      }
      turnId = `${control.record.id}:${control.turnSeq++}`
      const nudge = `${NUDGE_TEXT}\n\n${instruction}`
      const nudged = await ownSeatTurn({ control, actor, instruction: nudge, turnId, timeoutMs: Math.min(turnTimeoutMs, NUDGE_TIMEOUT_MS) })
      const done = applySeatActions(control, actor, { ...nudged, actions: nudged.actions }, { allowFallback: true })
      if (done) return
      // 上一回合里的动作可能仍有效（极少数先后顺序问题）：再试一次完整列表的兜底。
      applySeatActions(control, actor, { ...result, actions: result.actions }, { allowFallback: true })
      return
    }
    applySeatActions(control, actor, result, { allowFallback: true })
  }

  const cleanupSeats = async control => {
    for (const [, info] of control.seats) {
      try { if (info.bot?.id) await engine.deleteMemberBot(info.bot.id) } catch {}
      try { if (info.group?.id) await engine.deleteRoom(info.group.id) } catch {}
      try { await engine.mcp.remove(info.serverName) } catch {}
    }
    try { rmSync(control.workspaceDir, { recursive: true, force: true }) } catch {}
  }

  const failMatch = async (control, error) => {
    const message = String(error?.message ?? error)
    control.record.status = 'failed'
    control.record.scoredSeats = false
    control.record.error = message
    control.record.endedAt = nowIso()
    appendEvent(control, { type: 'match.failed', public: true, payload: { error: message } })
    try { persist() } catch {}
    try { await cleanupSeats(control) } catch {}
    log(`arena match failed: ${message}`)
  }

  const finishMatch = async control => {
    syncRecordState(control)
    control.record.endedAt = nowIso()
    control.record.scoredSeats = control.record.status === 'ended' && control.record.winner !== null && control.record.roles.length === seats
    try { persist() } catch {}
    try { await cleanupSeats(control) } catch {}
    log(`arena match ended: ${control.record.id} winner=${control.record.winner ?? 'none'}`)
  }

  const runMatch = async control => {
    try {
      while (control.state.status === 'running') {
        if (control.aborted) throw new Error('对局已停止')
        const actors = actorsOf(control.state)
        if (actors.length === 0) throw new Error(`没有可行动的席位（phase=${control.state.phase}）`)
        if (control.state.phase === 'day_vote') {
          const pending = actors.map(actor => ({
            actor,
            instruction: turnInstruction(control.state, actor, seats),
            turnId: `${control.record.id}:${control.turnSeq++}`,
          }))
          // 先写入所有席位的 turn.json 再并行送回合：同一票型快照，不互相偷看。
          for (const item of pending) {
            const seatInfo = control.seats.get(item.actor.seat)
            const stateDir = join(seatInfo.seatDir, '.werewolf')
            mkdirSync(stateDir, { recursive: true })
            writeFileSync(join(stateDir, 'actions.jsonl'), '')
            writeFileSync(join(stateDir, 'turn.json'), JSON.stringify({
              turnId: item.turnId,
              seat: item.actor.seat + 1,
              phase: control.state.phase,
              required: item.actor.required,
              tools: item.actor.tools,
              allowed: agentAllowed(item.actor.allowed),
              view: observationOf(control.state, item.actor.seat),
              writtenAt: Date.now(),
            }))
          }
          const results = await Promise.all(pending.map(async item => {
            const seatInfo = control.seats.get(item.actor.seat)
            let baseline = 0
            try {
              const page = await engine.history(seatInfo.group.sessionRef, { limit: 500 })
              baseline = turnDigestsOf(page?.messages ?? []).length
            } catch {}
            let sendError = null
            try {
              await engine.sendTurn({ roomId: seatInfo.group.id, text: item.instruction, sendId: item.turnId })
            } catch (error) {
              sendError = error
            }
            const waited = sendError === null
              ? await waitForDigest({ control, seatInfo, baseline, timeoutMs: turnTimeoutMs })
              : { digest: null, timedOut: true }
            if (waited.timedOut) control.record.diagnostics[item.actor.seat].timeouts += 1
            recordUsage(control, item.actor.seat, waited.digest)
            return {
              actor: item.actor,
              instruction: item.instruction,
              turnId: item.turnId,
              digest: waited.digest,
              timedOut: waited.timedOut,
              sendError,
              actions: readActions(seatInfo.seatDir, item.turnId),
            }
          }))
          if (control.aborted) throw new Error('对局已停止')
          for (const result of results) {
            let settled = result
            const hasRequired = result.actions.some(item => item.type === result.actor.required)
            if (!hasRequired && !result.timedOut && result.sendError === null) {
              const nudgeId = `${control.record.id}:${control.turnSeq++}`
              const seatInfo = control.seats.get(result.actor.seat)
              const stateDir = join(seatInfo.seatDir, '.werewolf')
              writeFileSync(join(stateDir, 'actions.jsonl'), '')
              writeFileSync(join(stateDir, 'turn.json'), JSON.stringify({
                turnId: nudgeId,
                seat: result.actor.seat + 1,
                phase: control.state.phase,
                required: result.actor.required,
                tools: result.actor.tools,
                allowed: agentAllowed(result.actor.allowed),
                view: observationOf(control.state, result.actor.seat),
                writtenAt: Date.now(),
              }))
              let baseline = 0
              try {
                const page = await engine.history(seatInfo.group.sessionRef, { limit: 500 })
                baseline = turnDigestsOf(page?.messages ?? []).length
              } catch {}
              try {
                await engine.sendTurn({ roomId: seatInfo.group.id, text: `${NUDGE_TEXT}\n\n${result.instruction}`, sendId: nudgeId })
              } catch {}
              const waited = await waitForDigest({ control, seatInfo, baseline, timeoutMs: Math.min(turnTimeoutMs, NUDGE_TIMEOUT_MS) })
              if (waited.timedOut) control.record.diagnostics[result.actor.seat].timeouts += 1
              recordUsage(control, result.actor.seat, waited.digest)
              settled = {
                ...result,
                turnId: nudgeId,
                actions: readActions(seatInfo.seatDir, nudgeId),
              }
            }
            applySeatActions(control, result.actor, settled, { allowFallback: true })
          }
        } else {
          const actor = actors[0]
          await runActor({ control, actor, instruction: turnInstruction(control.state, actor, seats) })
        }
        syncRecordState(control)
        persist()
      }
      await finishMatch(control)
    } catch (error) {
      await failMatch(control, error)
    } finally {
      if (active === control) active = null
    }
  }

  const startMatch = async ({ engineIds = null } = {}) => {
    if (active !== null) throw new Error('已有一局在进行中，等它结束再开下一局')
    const ready = await discoverEngines({ refresh: true })
    const names = new Map(ready.map(item => [item.id, item.name]))
    const ids = Array.isArray(engineIds) && engineIds.length > 0
      ? engineIds.filter(id => typeof id === 'string' && id !== '')
      : ready.map(item => item.id)
    if (ids.length === 0) throw new Error('没有可用引擎；先确认至少安装并登录了一个引擎')
    for (const id of ids) {
      if (!ready.some(item => item.id === id)) throw new Error(`引擎不可用：${id}`)
    }
    const schedule = buildSchedule({ engines: ids, seats, games })
    const endedCount = archive.filter(record => record?.status === 'ended').length
    const planned = schedule[endedCount % schedule.length]
    const matchId = `w-${randomUUID().slice(0, 8)}`
    const workspaceDir = join(workspaceRoot, 'werewolf', matchId)
    mkdirSync(workspaceDir, { recursive: true })
    const created = createMatch({ id: matchId, seed: planned.seed, seats })
    const record = {
      id: matchId,
      createdAt: nowIso(),
      endedAt: null,
      index: planned.index,
      seed: planned.seed,
      enginesBySeat: planned.enginesBySeat.map(engineId => ({
        id: engineId,
        name: names.get(engineId) ?? engineId,
      })).map(item => item.id),
      engineNames: Object.fromEntries(planned.enginesBySeat.map(engineId => [engineId, names.get(engineId) ?? engineId])),
      roles: created.state.players.map(player => player.role),
      seats: created.state.players.map(player => ({ seat: player.seat, alive: player.alive })),
      day: created.state.day,
      phase: created.state.phase,
      status: 'running',
      winner: null,
      error: null,
      scoredSeats: true,
      events: [],
      usage: Array.from({ length: seats }, () => ({ turns: 0, input: 0, output: 0, durationMs: 0 })),
      diagnostics: Array.from({ length: seats }, () => ({ violations: 0, fallbacks: 0, timeouts: 0 })),
      models: {},
    }
    const control = {
      id: matchId,
      record,
      state: created.state,
      seats: new Map(),
      workspaceDir,
      turnSeq: 1,
      aborted: false,
    }
    active = control
    archive.push(record)
    try {
      const seatsWithRoles = control.state.players
      for (const player of seatsWithRoles) {
        const seat = player.seat
        const engineId = planned.enginesBySeat[seat]
        const seatDir = join(workspaceDir, `seat-${seat + 1}`)
        mkdirSync(join(seatDir, '.werewolf'), { recursive: true })
        const serverName = `werewolf_${matchId.replaceAll('-', '')}_${seat + 1}`
        await ensureMcpServer({ name: serverName, seatDir })
        const teammates = player.role === ROLES.wolf
          ? control.state.players.filter(item => item.role === ROLES.wolf && item.seat !== seat)
          : []
        const bot = await engine.createMemberBot({
          name: `玩家${seat + 1}`,
          soul: soulForSeat({ seat, seats, role: player.role, teammates }),
          description: `狼人杀 ${seat + 1} 号位`,
          cwd: seatDir,
          lease: werewolfLease({ serverName, timeoutMs: turnTimeoutMs }),
          engine: engineId,
        })
        let group = null
        try {
          group = await engine.createRoom({
            name: `狼人杀-${matchId}-${seat + 1}`,
            goal: '狼人杀对局',
            bulletin: '你正在参加一局狼人杀。按裁判提示使用工具行动。',
            members: [bot.id],
            cwd: seatDir,
            leadId: bot.id,
            responder: { kind: 'member', botId: bot.id },
            followMentions: false,
          })
        } catch (error) {
          try { await engine.deleteMemberBot(bot.id) } catch {}
          throw error
        }
        control.seats.set(seat, { bot, group, serverName, seatDir, engineId })
      }
      for (const event of created.events) appendEvent(control, event)
      syncRecordState(control)
      persist()
      control.done = runMatch(control)
      return snapshotOf(record)
    } catch (error) {
      await failMatch(control, error)
      if (active === control) active = null
      throw error
    }
  }

  const snapshotOf = (record, { god = false } = {}) => {
    const ended = record.status === 'ended' || record.status === 'failed' || record.status === 'aborted'
    const reveal = god || ended
    const convertPayload = (type, payload = {}, showAll) => {
      if (type === 'night.action' && showAll) {
        return {
          ...payload,
          seat: (payload.seat ?? 0) + 1,
          ...(payload.target === undefined || payload.target === null ? {} : { target: payload.target + 1 }),
        }
      }
      if (type === 'vote') {
        return {
          ...payload,
          seat: (payload.seat ?? 0) + 1,
          target: (payload.target ?? 0) + 1,
          ...(payload.fallback === true ? { fallback: true } : {}),
        }
      }
      if (type === 'speech' || type === 'silent' || type === 'wolf.chat') {
        return { ...payload, seat: (payload.seat ?? 0) + 1 }
      }
      if (type === 'death') {
        return { ...payload, seats: Array.isArray(payload.seats) ? payload.seats.map(item => item + 1) : [] }
      }
      if (type === 'night.result' && showAll) {
        return {
          ...payload,
          ...(payload.wolfTarget === undefined || payload.wolfTarget === null ? {} : { wolfTarget: payload.wolfTarget + 1 }),
          ...(payload.poisonTarget === undefined || payload.poisonTarget === null ? {} : { poisonTarget: payload.poisonTarget + 1 }),
          ...(Array.isArray(payload.deaths) ? { deaths: payload.deaths.map(item => item + 1) } : {}),
        }
      }
      if (type === 'exile') {
        return {
          ...payload,
          exiled: payload.exiled === null || payload.exiled === undefined ? null : payload.exiled + 1,
          votes: Object.fromEntries(Object.entries(payload.votes ?? {}).map(([voter, target]) => [Number(voter) + 1, Number(target) + 1])),
        }
      }
      return payload
    }
    const events = (record.events ?? [])
      .filter(event => reveal || event.public !== false || event.type === 'match.created' || event.type === 'winner')
      .map(event => ({
        ...event,
        payload: (event.public === false && !reveal) ? {} : convertPayload(event.type, event.payload ?? {}, reveal),
      }))
    const rolesBySeat = new Map((record.roles ?? []).map((role, seat) => [seat, role]))
    const aliveBySeat = new Map((record.seats ?? []).map(item => [item.seat, item.alive]))
    const engineNames = record.engineNames ?? {}
    return {
      id: record.id,
      status: record.status,
      day: record.day,
      phase: record.phase,
      phaseName: phaseNameOf(record.phase),
      winner: record.winner,
      seed: record.seed,
      index: record.index,
      error: record.error ?? null,
      startedAt: record.createdAt,
      endedAt: record.endedAt ?? null,
      seats: Array.from({ length: seats }, (_, seat) => {
        const role = rolesBySeat.get(seat) ?? null
        const hidden = !reveal && record.status === 'running'
        const engineId = record.enginesBySeat?.[seat] ?? ''
        return {
          seat: seat + 1,
          alive: aliveBySeat.get(seat) !== false,
          role: hidden ? null : role,
          roleName: hidden || role === null ? null : ROLE_NAMES[role],
          engine: ended ? (engineNames[engineId] ?? engineId) : null,
          engineId: ended ? engineId : null,
        }
      }),
      events,
    }
  }

  const phaseNameOf = phase => ({
    night_wolves: '狼人行动',
    night_seer: '预言家查验',
    night_witch: '女巫行动',
    day_speak: '白天发言',
    day_vote: '投票',
    ended: '已结束',
  }[phase] ?? phase)

  const matchSummaryOf = record => ({
    id: record.id,
    status: record.status,
    day: record.day,
    phase: record.phase,
    winner: record.winner,
    createdAt: record.createdAt,
    endedAt: record.endedAt ?? null,
    seed: record.seed,
    index: record.index,
    engines: (record.enginesBySeat ?? []).map((engineId, seat) => ({
      seat: seat + 1,
      engine: engineId,
      name: record.engineNames?.[engineId] ?? engineId,
    })),
    roles: record.roles ?? [],
  })

  const state = async ({ god = false, matchId = null } = {}) => {
    const ready = await discoverEngines()
    const ids = ready.map(item => item.id)
    let upcoming = null
    if (ids.length > 0) {
      try {
        const schedule = buildSchedule({ engines: ids, seats, games })
        const endedCount = archive.filter(record => record?.status === 'ended').length
        const planned = schedule[endedCount % schedule.length]
        upcoming = { index: planned.index, seed: planned.seed, enginesBySeat: planned.enginesBySeat, roles: planned.roles }
      } catch {}
    }
    const selected = matchId !== null
      ? archive.find(record => record.id === matchId) ?? null
      : active !== null ? active.record : null
    return {
      engines: ready,
      upcoming,
      active: active !== null ? snapshotOf(active.record, { god }) : null,
      match: selected !== null ? snapshotOf(selected, { god }) : null,
      matches: archive.slice().reverse().map(matchSummaryOf),
      scoreboard: scoreboardOf(archive),
      rulesVersion: 'werewolf-6p-v1',
    }
  }

  const stopMatch = async () => {
    if (active === null) return false
    active.aborted = true
    for (const [, info] of active.seats) {
      try { if (info.bot?.id) await engine.interruptBot(info.bot.id, {}) } catch {}
    }
    try { await active.done } catch {}
    return true
  }

  return {
    state,
    startMatch,
    stopMatch,
    snapshotOf,
    matchSummaryOf,
    discoverEngines,
    async whenIdle() {
      if (active !== null && active.done !== undefined) await active.done
    },
    archive,
  }
}
