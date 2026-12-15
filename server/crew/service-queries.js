import { join } from 'node:path'
import { briefOf } from './brief.js'
import { presentRoom } from './presentation.js'
import { listRoomTypes } from './rooms/kinds.js'
import { roomPresentationOfRoom } from './rooms/kinds.js'
import { composeRoundView, roundSummaryOf } from './rounds/record.js'
import { toDisplayText } from './members/labels.js'
import { fail, ok } from './result.js'
import { messageOrderOf } from '../../shared/message-order.js'
import { nextActionOf, verificationObligationsOf } from './rooms/studio/facade.js'

export const createServiceQueries = ({
  store,
  engine,
  roles,
  roomFiles,
  files,
  profileOf = null,
}) => {
  const {
    readRoom,
    readRooms,
    readRecentMessages,
    readMessageCount,
    readMessagesSince,
    readAssignments,
    readEvents,
    readWorkRound,
    readWorkRounds,
  } = store

  const publicMessage = message => {
    if (message.meta === undefined) return message
    const { baseId, turnId, turnFinal, sendId, echo, pendingSend, ...meta } = message.meta
    return { ...message, meta }
  }

  // 验收探针只在 Lodge 用同一个 patch 目录启动时才能把缺陷放进复核副本；探针先读这里，不盲跑。
  const health = async () => ok({
    server: 'lodge',
    runtime: await engine.health(),
    probes: { reviewPatch: Boolean(process.env.LODGE_PROBE_REVIEW_PATCH_DIR) },
  })

  // 列表读摘要、详情读全量：房间多了，第一个塌的就是把每个房间的整段历史都塞进一次快照。
  // 摘要只需要“最近这条是什么、什么时候”，3 条就够（行状态、停因、最近活动时间）；
  // 打开的房间在详情接口里取全量，快照不再替它搬几千条。
  const SUMMARY_MESSAGES = 3
  const SUMMARY_ASSIGNMENTS = 40
  const FULL_MESSAGES = 400
  // 投影（workState/停因/交付）要看判定、最后动静和复核请求，3 条摘要不够；
  // 但界面只拿摘要，多读的这一段只进投影，不发给客户端。
  const PROJECTION_MESSAGES = 200
  const FULL_ASSIGNMENTS = 200

  const displayMessagesOf = (room, limit) => {
    const presentation = roomPresentationOfRoom(room)
    const ordered = readRecentMessages(room.id, limit)
      .slice()
      .sort((a, b) => messageOrderOf(a) - messageOrderOf(b))
    return presentation.filterMessages(ordered)
      .map(publicMessage)
      .map(message => (
        typeof message.text === 'string' ? { ...message, text: toDisplayText(room, message.text) } : message
      ))
  }

  // 打开的房间先给一段消息窗口；“加载更早”把窗口翻倍，直到全部历史。
  const MAX_FULL_MESSAGES = 5000
  const messageLimitOf = requested => {
    const value = Number(requested)
    if (!Number.isFinite(value)) return FULL_MESSAGES
    return Math.min(MAX_FULL_MESSAGES, Math.max(FULL_MESSAGES, Math.floor(value)))
  }
  const roomViewOf = (room, { full = false, messages: requestedMessages = null } = {}) => {
    const messageLimit = full ? messageLimitOf(requestedMessages) : PROJECTION_MESSAGES
    const projectionMessages = displayMessagesOf(room, messageLimit)
    const messages = full ? projectionMessages : projectionMessages.slice(-SUMMARY_MESSAGES)
    const assignments = readAssignments(room.id, { limit: full ? FULL_ASSIGNMENTS : SUMMARY_ASSIGNMENTS })
    const events = readEvents?.(room.id, 5000) ?? []
    // 一个活动回合只有一个下一步：界面、对账和诊断读同一份派生。
    const workQueue = typeof store.readWork === 'function' ? (store.readWork(room.id) ?? []) : []
    const view = {
      ...presentRoom(room, projectionMessages, assignments, events),
      nextAction: nextActionOf({ room, queue: workQueue }),
      brief: briefOf(room),
      messages,
      rounds: readWorkRounds(room.id).map(roundSummaryOf),
      ...(full
        ? {
          window: {
            messages: messageLimit,
            hasEarlier: (readMessageCount?.(room.id) ?? 0) > messageLimit,
          },
        }
        : { messagesSummary: true }),
    }
    // 义务视图只在打开的房间上算：列表里每间房都推导一遍会把状态请求拖慢。
    if (full && room.roomType === 'studio') {
      const raw = readRecentMessages(room.id, 5000)
        .slice()
        .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
      view.verification = verificationObligationsOf({ room, messages: raw, events })
    }
    return view
  }

  // 这台机器上有哪些 Agent、房间能开什么，几十秒内不会变：每次状态请求都打两次基座 HTTP，
  // 房间一多就把“打开界面”拖在两次网络往返上。短缓存 + 失败不缓存。
  const UPSTREAM_TTL_MS = 30_000
  let upstream = { at: 0, engines: null, features: null, enginesIssue: '' }

  const readUpstream = async () => {
    if (upstream.engines !== null && Date.now() - upstream.at < UPSTREAM_TTL_MS) {
      return { engines: upstream.engines, features: upstream.features, enginesIssue: upstream.enginesIssue }
    }
    let engines = []
    let enginesIssue = ''
    // 读不到和“没有”是两件事：基座不在线时要说清，界面不能写成“没有找到 Agent”。
    try {
      engines = await engine.instances()
    } catch {
      engines = []
      enginesIssue = '没连上基座，读不到这台电脑上的 Agent。'
    }
    let features = { skillsLibrary: false }
    try {
      features = await engine.features()
    } catch {
      features = { skillsLibrary: false }
    }
    if (enginesIssue === '') upstream = { at: Date.now(), engines, features, enginesIssue }
    return { engines, features, enginesIssue }
  }

  const state = async ({ openRoomId = null } = {}) => {
    const rooms = readRooms()
    const { engines, features, enginesIssue } = await readUpstream()
    return {
      roles,
      features,
      roomTypes: listRoomTypes(),
      profile: typeof profileOf === 'function'
        ? profileOf()
        : typeof store.readProfile === 'function'
          ? store.readProfile()
          : { name: '', avatar: null, updatedAt: null },
      rooms: rooms.map(room => roomViewOf(room, { full: room.id === openRoomId })),
      // 项目是轮次的分组，界面没有消费者：不放进每次状态响应（以前 1 间房带 100+ 个项目）。
      // 需要项目视图时再按 project id 单独取，而不是每次全量发。

      engines,
      ...(enginesIssue === '' ? {} : { enginesIssue }),
    }
  }

  // 房间详情：列表只给摘要，打开的那间房单独取全量消息和交接。
  const roomState = (roomId, { messages = null } = {}) => {
    const room = readRoom(roomId)
    if (room === null) return fail('not_found', '没有这个房间')
    return ok({ room: roomViewOf(room, { full: true, messages }) })
  }

  // 旧轮是历史，只读：按轮取消息，永不混进当前轮。
  const roundDetail = (roomId, roundId) => {
    const room = readRoom(roomId)
    if (room === null || room.kind !== 'room') return fail('not_found', '没有这个房间')
    const round = readWorkRound(roundId, roomId)
    if (round === null) return fail('not_found', '没有这一轮')
    const ordered = readRecentMessages(room.id, 5000, { workRoundId: round.id })
      .slice()
      .sort((a, b) => messageOrderOf(a) - messageOrderOf(b))
    const messages = ordered
      .map(publicMessage)
      .map(message => (
        typeof message.text === 'string' ? { ...message, text: toDisplayText(room, message.text) } : message
      ))
    const view = composeRoundView(room, round)
    const assignments = readAssignments(room.id, { workRoundId: round.id, limit: 500 })
    const events = readEvents?.(room.id, 5000) ?? []
    return ok({
      round,
      room: presentRoom(view, messages, assignments, events),
      messages,
    })
  }

  // 检查或接入会改变引擎事实；下一次状态请求要立刻读到，不等短缓存过期。
  const invalidateEngines = () => {
    upstream = { ...upstream, at: 0, engines: null, enginesIssue: '' }
  }

  // 显式检查：只有这里会执行用户机器上的引擎命令；列表永远只读记录。
  const checkEngines = async (kinds = []) => {
    const wanted = Array.isArray(kinds)
      ? kinds.filter(kind => typeof kind === 'string' && kind.trim() !== '')
      : []
    if (typeof engine.probe !== 'function') {
      try {
        return ok({ engines: await engine.instances() })
      } catch {
        return fail('upstream', '没能读到这台电脑上的 Agent')
      }
    }
    try {
      const engines = await engine.probe(wanted)
      invalidateEngines()
      return ok({ engines })
    } catch (error) {
      return fail('upstream', `没能检查这台电脑上的 Agent：${String(error?.message ?? error)}`)
    }
  }

  // 用户主动接入：给一台没接的引擎一次冒烟，画像写进用户目录。
  // 只在这一步执行用户机器上的命令；列表和检查都不会替它登记。
  const registerEngine = async ({ id = '', path = null } = {}) => {
    const wanted = typeof id === 'string' ? id.trim() : ''
    const target = typeof path === 'string' ? path.trim() : ''
    if (wanted === '' && target === '') {
      return fail('invalid', '要选一台本机的程序，或者给出引擎名字')
    }
    if (typeof engine.register !== 'function') {
      return fail('upstream', '这台基座还没有接入入口；升级基座后再试')
    }
    try {
      const engines = await engine.register({
        ...(wanted === '' ? {} : { id: wanted }),
        ...(target === '' ? {} : { path: target }),
      })
      invalidateEngines()
      return ok({ engines })
    } catch (error) {
      return fail('upstream', String(error?.message ?? error))
    }
  }

  const messagesSince = since => readMessagesSince(since).map(publicMessage)

  const evidence = (roomId, messageId) => {
    const room = readRoom(roomId)
    if (room === null) return fail('not_found', '没有这个房间')
    const file = join(roomFiles.roomDir(room), 'evidence', `${messageId}.json`)
    if (!files.exists(file)) return fail('not_found', '找不到这份记录')
    return { ok: true, bytes: files.read(file) }
  }

  return { health, state, roomState, checkEngines, registerEngine, roundDetail, messagesSince, evidence }
}
