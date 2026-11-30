import { join } from 'node:path'
import { briefOf } from './brief.js'
import { presentRoom } from './presentation.js'
import { listRoomTypes } from './rooms/kinds.js'
import { roomPresentationOfRoom } from './rooms/kinds.js'
import { composeRoundView, roundSummaryOf } from './rounds/record.js'
import { toDisplayText } from './members/labels.js'
import { fail, ok } from './result.js'
import { messageOrderOf } from '../../shared/message-order.js'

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
    readMessagesSince,
    readAssignments,
    readProjects,
    readWorkRound,
    readWorkRounds,
    readWorkRoundsByProject,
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
  // 摘要仍带最近一段消息和交接（停因、注意力要用），只是不把几千条搬来搬去。
  const SUMMARY_MESSAGES = 150
  const SUMMARY_ASSIGNMENTS = 120
  const FULL_MESSAGES = 5000
  const FULL_ASSIGNMENTS = 500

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

  const roomViewOf = (room, { full = false } = {}) => {
    const messages = displayMessagesOf(room, full ? FULL_MESSAGES : SUMMARY_MESSAGES)
    const assignments = readAssignments(room.id, { limit: full ? FULL_ASSIGNMENTS : SUMMARY_ASSIGNMENTS })
    return {
      ...presentRoom(room, messages, assignments),
      brief: briefOf(room),
      messages,
      rounds: readWorkRounds(room.id).map(roundSummaryOf),
      ...(full ? {} : { messagesSummary: true }),
    }
  }

  const state = async ({ openRoomId = null } = {}) => {
    const rooms = readRooms()
    let engines = []
    // 读不到和“没有”是两件事：基座不在线时要说清，界面不能写成“没有找到 Agent”。
    let enginesIssue = ''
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
      projects: readProjects().map(project => ({
        ...project,
        rounds: readWorkRoundsByProject(project.id).map(roundSummaryOf),
      })),
      engines,
      ...(enginesIssue === '' ? {} : { enginesIssue }),
    }
  }

  // 房间详情：列表只给摘要，打开的那间房单独取全量消息和交接。
  const roomState = roomId => {
    const room = readRoom(roomId)
    if (room === null) return fail('not_found', '没有这个房间')
    return ok({ room: roomViewOf(room, { full: true }) })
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
    return ok({
      round,
      room: presentRoom(view, messages, assignments),
      messages,
    })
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
      return ok({ engines: await engine.probe(wanted) })
    } catch (error) {
      return fail('upstream', `没能检查这台电脑上的 Agent：${String(error?.message ?? error)}`)
    }
  }

  // 自动注册：用户点了“注册”才执行这台程序；成功后列表就是最新事实。
  const registerEngine = async body => {
    if (typeof engine.register !== 'function') {
      return fail('upstream', '这台基座还没有注册入口；升级基座后再试')
    }
    try {
      const engines = await engine.register({
        id: typeof body?.id === 'string' ? body.id : '',
        path: typeof body?.path === 'string' ? body.path : null,
      })
      return ok({ engines })
    } catch (error) {
      return fail('upstream', `没能注册这台 Agent：${String(error?.message ?? error)}`)
    }
  }

  const messagesSince = since => readMessagesSince(since).map(publicMessage)

  const evidence = (roomId, messageId) => {
    const room = readRoom(roomId)
    if (room === null) return fail('not_found', '没有这个房间')
    const file = join(roomFiles.roomDir(room), 'evidence', `${messageId}.json`)
    if (!files.exists(file)) return fail('not_found', '没有这份证据')
    return { ok: true, bytes: files.read(file) }
  }

  return { health, state, roomState, checkEngines, registerEngine, roundDetail, messagesSince, evidence }
}
