import { randomUUID } from 'node:crypto'
import * as log from '../../log.js'
import { createBodySwap } from '../../kernel/live/body-swap.js'
import { createLiveApprovals } from '../../kernel/live/approvals.js'
import { cardAnswerLedgerOf, markCardAnswer } from '../../card-ledger.js'
import { createMessageProjector } from '../../kernel/live/projection.js'
import { createRoomRefresher } from '../../kernel/live/refresh.js'
import { createMemberSync } from '../../kernel/live/sync.js'
import { createRoomChat, echoHumanMessage } from '../../kernel/live/bus.js'
import { createSupervisorRunner } from '../../supervisor-runner.js'
import { applySupervisorFact, clearSupervisorFact } from '../../supervisor-consumer.js'
import { enterPause } from '../../pause.js'
import { PAUSE_REASON, ROOM_STATE } from '../../../../shared/states.js'
import { memberDisplayName } from '../../members/labels.js'
import { systemNotice } from '../../notices.js'
import { chatPartyOfRef, leadMemberOf } from '../../room-members.js'
import { heartbeatOwnerOf } from './liveness.js'
import { turnStartedAtOf } from '../../../../shared/turn-time.js'
import { createSurfaces } from '../../surface-delivery.js'
import { resetWriteGuard } from '../../workspace/guard.js'
import { roomModeOfRoom } from '../kinds.js'
import { sessionContractOf } from '../session-scope.js'
import { resolveRoomType } from '../kinds.js'
import { idleRoundOf } from '../../round-idle.js'
import { sweepOverdueWaits } from '../../waits.js'
import { supportsRuntime } from '../../runtime-port.js'
import { createChatRuntime } from '../chat/runtime.js'
import { createStudioRuntime } from '../studio/runtime/runtime.js'
import { applyDecisionDefault } from '../studio/runtime/decision-default.js'
import { retireRoomResources } from './retire.js'
import { inputGroupsOf } from '../../inputs.js'
import { isBusyRefusal } from '../../base-error.js'
import { applyRoundEvents } from '../../rounds/command.js'
import { handleMemberDelivery } from '../../system-delivery.js'

// 一句没赶上的人话最多等多久：超过就摆成没发出去，不再无限重投。
const RESEND_MAX_MS = 2 * 60 * 60 * 1000

// 基座重启后，之前等回答的卡在基座那边已经不存在：本地标成已失效，别让它永远挂着。
// 历史重放会把旧卡重新落库，所以要在成员历史同步之后调用。
const sweepStaleCards = (store, roomId, before) => {
  const room = store.readRoom(roomId)
  const messages = store.readMessages(roomId)
  const answered = cardAnswerLedgerOf(room)
  // 只收比 attach 更早的卡；attach 期间实时送来的问题还在等，不能当成旧卡。
  const stale = [...new Set(messages
    .filter(message => (
      message.kind === 'question' &&
      typeof message.meta?.card?.requestId === 'string' &&
      (typeof message.ts !== 'number' || message.ts < before)
    ))
    .map(message => message.meta.card.requestId))]
    .filter(requestId => !answered.has(requestId))
  for (const requestId of stale) {
    // 失效也是了结：记进同一本账，界面不会再把它当成一张还能回答的卡。
    markCardAnswer(store, roomId, requestId)
    store.appendMessage(roomId, {
      kind: 'system',
      text: '房间重新连接，之前等回答的问题已失效。',
      meta: { kind: 'card-answered', requestId },
    })
  }
}

// M3 实时房间：一个房间 = 三个独立的基座线程/工作区，产品时间线仍由 Lodge 持有。
export const createLiveRooms = ({
  store,
  engine,
  emit,
  ports,
  approvalTimeoutMs,
  retryMs = 30_000,
  startAttempts = 4,
  surfaces = createSurfaces({ engine, store }),
}) => {
  const { roomFiles } = ports
  const entries = new Map()
  const pendingAttach = new Map()
  let retryScheduled = false
  // 服务层在建房时注入：规划师对齐回合结束后自动确认对齐，不再等人点一个没有界面的确认。
  let confirmStage = null
  let applyPlan = null
  let rewindStage = null
  let stopRound = null
  let resumeRound = null
  let promiseRunner = null
  let emailRunner = null
  const projector = createMessageProjector({ store })
  const refresher = createRoomRefresher({ store, engine, emit })
  // 监督面：worker 自己的事件循环，只读心跳；事实进房间，动作走 resume / cancel。
  const supervisor = createSupervisorRunner({
    onFact: fact => {
      store.appendEvent?.(fact.roomId, `supervisor.${fact.kind}`, fact)
      applySupervisorFact(store, fact)
    },
    onAlive: roomId => clearSupervisorFact(store, roomId),
    onAction: fact => {
      if (fact.kind === 'nudge') return resumeForSupervisor(fact.roomId)
      if (fact.kind === 'pause') return pauseForSupervisor(fact.roomId)
      if (fact.kind === 'dispatch-missing') return pauseForMissingDispatch(fact)
    },
    onError: error => log.warn(`[lodge] 监督面 worker：${String(error?.message ?? error)}`),
  })

  // 提醒一次 = 接回同一会话；不是新开一拍。
  const resumeForSupervisor = async roomId => {
    const entry = entries.get(roomId)
    if (entry === undefined) return
    await entry.strategy.resume(entry)
  }

  // 一个窗口后仍没心跳：先停下当前回合，再把房间交回人。人点“接回”走已有的 resume。
  const pauseForSupervisor = async roomId => {
    const room = store.readRoom(roomId)
    if (room === null || room.state !== ROOM_STATE.active) return
    const paused = store.updateRoom(roomId, current => {
      if (!enterPause(current, PAUSE_REASON.supervisor)) return null
      return { events: [{ type: 'room.paused', payload: { reason: 'supervisor' } }] }
    })
    if (paused !== null) emit('room', paused)
    try { await cancel({ roomId }) } catch (error) {
      log.warn(`supervisor pause cancel failed: ${roomId} ${error?.message ?? error}`)
    }
  }

  // 派工送出去了，基座却一直没起回合：没有心跳可看，监督面只在窗口过去后交回这条事实。
  // 不自动重派；先把房间停在这里，人接回时走已有的 resume。
  const pauseForMissingDispatch = async fact => {
    const room = store.readRoom(fact.roomId)
    if (room === null || room.state !== ROOM_STATE.active) return
    const name = fact.memberId === 'host'
      ? (room.chatHost?.name ?? '主持人')
      : memberDisplayName(room, fact.memberId)
    systemNotice({
      store,
      roomId: fact.roomId,
      text: `这一步派出去以后，${name}一直没有开工；先把房间停在这里，接回会重新叫它。`,
      show: true,
      meta: { dispatchMissing: true, memberId: fact.memberId },
    })
    await pauseForSupervisor(fact.roomId)
  }
  const approvals = createLiveApprovals({
    store,
    engine,
    emit,
    approvalTimeoutMs,
    readOnlyFor: room => roomModeOfRoom(room)?.approvalReadOnly?.(room) === true,
  })
  const sync = createMemberSync({
    store,
    engine,
    projector,
    // 成员线程的心跳自带成员身份：派工预期就靠它销账。
    onHeartbeat: (entry, event, memberId) => supervisor.observe(entry.roomId, { ...event, memberId }),
    // 短回合可能一个心跳都没有：回合消息本身就是“已经开工”的事实。
    // 带上开始时刻：成员同步会重放历史，旧回合不能替刚派出的活销账。
    onTurn: (entry, memberId, message) => supervisor.settle({
      roomId: entry.roomId,
      memberId,
      startedAt: turnStartedAtOf(message),
    }),
  })
  const refreshRoom = refresher.refresh
  const strategies = [
    createChatRuntime({
      store,
      engine,
      emit,
      refreshRoom,
      // 聊天的送出也预期一个回合；群线程任意心跳到达即算这一位已经开工。
      onSendTurn: ({ roomId, memberId, sendId }) => supervisor.expect({
        roomId,
        memberId,
        assignmentId: sendId,
        kind: 'chat',
        sentAt: Date.now(),
      }),
    }),
    createStudioRuntime({
      store,
      engine,
      emit,
      ports,
      approvals,
      refreshRoom,
      setMembers: (roomId, ids) => chat.setMembers(roomId, ids),
      confirmStage: (roomId, index, options) => confirmStage?.(roomId, index, options),
      applyPlan: (roomId, proposal) => applyPlan?.(roomId, proposal),
      rewindStage: (roomId, request) => rewindStage?.(roomId, request),
      stopRound: (roomId, request) => stopRound?.(roomId, request),
      resumeRound: roomId => resumeRound?.(roomId),
      // 每一次送出都预期这一位会起回合；监督面按成员销账，超窗就交回“派工没有回合”。
      onSendTurn: ({ roomId, memberId, sendId }) => supervisor.expect({
        roomId,
        memberId,
        assignmentId: sendId,
        sentAt: Date.now(),
      }),
    }),
  ]
  const strategyFor = room => {
    const typeId = resolveRoomType(room?.roomType)?.id ?? ''
    const strategy = strategies.find(item => item.owns(typeId))
    if (strategy === undefined) throw new Error(`没有 ${room?.roomType ?? '未知'} 房型的策略`)
    return strategy
  }
  const memberHandlers = {
    answerPermission: (entry, memberId, message) => approvals.answerPermission(entry, memberId, message, refreshRoom),
    refresh: refreshRoom,
  }

  const chat = createRoomChat({
    store,
    engine,
    projector,
    refresh: refreshRoom,
    emit,
    onPermission: (entry, memberId, message, chatRoom) => entry.strategy.permissionCard(entry, memberId, message, chatRoom),
    onTurn: (entry, room, message) => {
      const pending = entry.strategy.captureTurn?.(entry, message)
      const current = store.readRoom(entry.roomId) ?? room
      const memberId = chatPartyOfRef(current, message.authorRef)
      if (memberId !== null) {
        supervisor.settle({
          roomId: entry.roomId,
          memberId,
          startedAt: turnStartedAtOf(message),
        })
      }
      return pending
    },
    onTool: (entry, room, message) => entry.strategy.toolGuard?.(entry, room, message),
    onHeartbeat: (entry, event) => {
      const owner = heartbeatOwnerOf({ room: store.readRoom(entry.roomId), event, members: entry.members })
      if (owner === null) return
      // 群聊订阅也收成员私有线程的心跳；那些要按成员销账，不能都当成聊天室心跳。
      supervisor.observe(entry.roomId, { ...event, ...owner })
    },
  })

  const markDisconnected = (roomId, error) => {
    const text = `Lodge 服务连接中断：${error?.message ?? error}`
    const updated = store.updateRoom(roomId, current => {
      if (current.live !== true) return null
      if (current.connectionError === text) return null
      current.connectionError = text
      return { events: [{ type: 'room.connection', payload: { connected: false } }] }
    })
    if (updated !== null) emit('room', updated)
  }

  const markConnected = roomId => {
    const updated = store.updateRoom(roomId, current => {
      if (current.connectionError === undefined || current.connectionError === null) return null
      delete current.connectionError
      return { events: [{ type: 'room.connection', payload: { connected: true } }] }
    })
    if (updated !== null) emit('room', updated)
  }

  let retry = () => {}
  const scheduleRetry = () => {
    if (retryScheduled) return
    retryScheduled = true
    retry = () => {
      retryScheduled = false
      void start(0)
    }
    setTimeout(() => retry(), retryMs).unref()
  }

  const attachNow = async (room, { resume = true } = {}) => {
    const members = (room.members ?? []).filter(member => typeof member.body?.roomRef === 'string' && member.body.roomRef !== '')
    // Lodge 是一间只有主持人的聊天室：没有成员线程，但主持人自己就是基座房间。
    const hostRef = room.chatHost?.memberRef
    const hostOnlyChat = members.length === 0 && typeof hostRef === 'string' && hostRef !== '' &&
      roomModeOfRoom(room)?.allowsHostOnly?.(room) === true
    if (members.length === 0 && !hostOnlyChat) throw new Error('房间没有成员线程')
    const strategy = strategyFor(room)
    const entry = {
      roomId: room.id,
      members: new Map(),
      strategy,
      syncing: new Set(),
      heldCards: new Map(),
      deciding: new Set(),
      approvalTimers: new Map(),
      refreshedAt: 0,
    }
    try {
      // 每套房型自己创建运行时：聊天室是发言调度，工作室是阶段/验收回合。
      strategy.create(entry, room)
      entries.set(room.id, entry)
      await approvals.expireApprovals(entry, room.id, '房间重新连接，上一张权限卡已不在等待')
      const attachedAt = Date.now()
      const bases = await engine.rooms()
      for (const member of members) {
        const base = bases.find(item => item.id === member.body.roomRef)
        if (base === undefined) throw new Error(`engine 里没有 ${member.id} 成员线程`)
        entry.members.set(member.id, { roomRef: base.id, sessionRef: base.sessionRef, unsubscribe: null })
        await sync.syncMember(entry, member.id)
        sync.subscribeMember(entry, member.id, memberHandlers)
      }
      // 成员历史同步会把基座重放出来的旧卡重新落库，所以扫完旧卡再进房间。
      sweepStaleCards(store, room.id, attachedAt)
      const liveRoom = await chat.ensure(room)
      chat.subscribe(entry, liveRoom)
      roomFiles.writeGoal(liveRoom)
      roomFiles.writeProgress?.(liveRoom, store.readRecentMessages(room.id))
      await refreshRoom(entry, { force: true })
      if (approvals.resumeApprovalPauseIfSettled(room.id) !== null) await refreshRoom(entry, { force: true })
      if (resume) await strategy.resume(entry)
      markConnected(room.id)
      const current = store.readRoom(room.id) ?? room
      await strategy.resumeIfRunning?.(entry, current)
      emit('room', current)
      log.info(`live room attached: ${current.name} ${room.id}`)
      return entry
    } catch (error) {
      // 半途失败不能留下一个“已连接”的空 entry，否则后续 attach 会直接复用它。
      try { entry.strategy?.detach?.(entry) } catch {}
      try { chat.detach(entry) } catch {}
      for (const target of entry.members.values()) {
        try { target.unsubscribe?.() } catch {}
      }
      entries.delete(room.id)
      throw error
    }
  }

  const attach = async (room, options) => {
    const existing = entries.get(room.id)
    if (existing !== undefined) return existing
    const pending = pendingAttach.get(room.id)
    if (pending !== undefined) return pending
    const task = attachNow(room, options)
    pendingAttach.set(room.id, task)
    try {
      return await task
    } finally {
      pendingAttach.delete(room.id)
    }
  }

  const attachMember = async (roomId, memberId) => {
    const entry = entries.get(roomId)
    if (entry === undefined) return false
    if (entry.members.has(memberId)) return true
    const room = store.readRoom(roomId)
    const member = room?.members?.find(item => item.id === memberId)
    const ref = member?.body?.roomRef
    if (typeof ref !== 'string' || ref === '') throw new Error(`房间没有 ${memberId} 成员线程`)
    const bases = await engine.rooms()
    const base = bases.find(item => item.id === ref)
    if (base === undefined) throw new Error(`engine 里没有 ${memberId} 成员线程`)
    entry.members.set(memberId, { roomRef: base.id, sessionRef: base.sessionRef, unsubscribe: null })
    await sync.syncMember(entry, memberId)
    sync.subscribeMember(entry, memberId, memberHandlers)
    return true
  }

  const detachMember = (roomId, memberId) => {
    const entry = entries.get(roomId)
    const target = entry?.members.get(memberId)
    if (target === undefined) return false
    target.unsubscribe?.()
    entry.members.delete(memberId)
    return true
  }

  const bodySwap = createBodySwap({ store, engine, emit, attachMember, detachMember })

  // 删房时把成员身体、隐藏 Bot 和房间聊天群一起退役；工作区与用户文件不在这层处理。
  const retireRoomBots = async room => retireRoomResources({ engine, room })

  const detach = roomId => {
    const entry = entries.get(roomId)
    if (entry === undefined) return
    entry.strategy?.detach(entry)
    void approvals.expireApprovals(entry, roomId, '房间绑定已断开，上一张权限卡已不在等待')
    chat.detach(entry)
    for (const target of entry.members.values()) target.unsubscribe?.()
    supervisor.forget(roomId)
    entries.delete(roomId)
    resetWriteGuard(roomId)
  }

  const start = async (attempt = 0) => {
    let failed = false
    try {
      await engine.rooms()
      for (const room of store.readRooms()) {
        if (room.live !== true) continue
        try {
          await attach(room)
          markConnected(room.id)
        } catch (error) {
          failed = true
          // attach 可能是半途失败：已经建好的订阅要先拆掉，否则每次重试都多留一条连接。
          detach(room.id)
          markDisconnected(room.id, error)
          log.warn(`live room not attached: ${room.id} ${error?.message ?? error}`)
        }
      }
    } catch (error) {
      if (attempt < startAttempts) {
        setTimeout(() => void start(attempt + 1), retryMs).unref()
        return
      }
      for (const room of store.readRooms()) {
        if (room.live === true) markDisconnected(room.id, error)
      }
      log.warn(`live rooms not started: ${error?.message ?? error}`)
      scheduleRetry()
      return
    }
    if (failed) scheduleRetry()
  }

  const sendToMember = async (roomId, memberId, text, options = {}) => {
    const entry = entries.get(roomId)
    if (entry === undefined) throw new Error('房间还没有连上')
    const room = store.readRoom(roomId)
    const sendId = typeof options.sendId === 'string' && options.sendId !== '' ? options.sendId : randomUUID()
    // 工作室的派发和复核都走群聊 @；聊天室没有成员线程派发。
    try {
      return await entry.strategy.sendToMember(entry, room, memberId, text, { ...options, sendId })
    } catch (error) {
      // 人说的话不能因为成员正忙（基座 409）就丢：先落成待发，等它空出来再原样投一次。
      if (!isBusyRefusal(error) || options.from !== 'you') throw error
      echoHumanMessage({
        store,
        roomId,
        text,
        sendId,
        meta: { pending: true, pendingSend: { memberId, text, options } },
      })
      store.enqueueWork?.({
        roomId,
        kind: 'member.resend',
        payload: { sendId },
        dedupeKey: `send:${sendId}`,
        availableAt: Date.now() + 1000,
      })
      return { accepted: true, pending: true, sendId }
    }
  }

  const send = async (roomId, text, { mentions = [], meta = {}, inputs = null } = {}) => {
    const entry = entries.get(roomId)
    if (entry === undefined) throw new Error('房间还没有连上')
    if (entry.strategy.busyReview(entry)) throw new Error('验收员还在看，等结论出来再继续')
    const room = store.readRoom(roomId)
    if (room === null) throw new Error('没有这个房间')
    // 成员默认休眠，只有被 @ 才唤醒；人直接说话时默认唤醒主成员，避免“发了没人回”。
    const addressed = mentions.some(id => room.members?.some(member => member.id === id))
    const lead = !addressed && !/@[^\s，,。]+/.test(text)
      ? memberDisplayName(room, leadMemberOf(room)?.id ?? '')
      : ''
    // 自动唤醒的 @ 只发给基座，不写进房间记录；人看到的仍是自己说的话。
    return chat.send(room, lead === '' ? text : `@${lead} ${text}`, { displayText: text, mentions, meta, inputs })
  }

  const requestReview = async (roomId, stage) => {
    const entry = entries.get(roomId)
    if (entry === undefined) throw new Error('房间还没有连上')
    return entry.strategy.requestReview(entry, stage)
  }

  const startStage = async (room, index) => {
    const entry = entries.get(room.id)
    if (entry === undefined) throw new Error('房间还没有连上')
    return entry.strategy.startStage(entry, room, index)
  }

  const startChat = async (room, options = {}) => {
    const entry = entries.get(room.id)
    if (entry === undefined) throw new Error('房间还没有连上')
    return entry.strategy.start(entry, room, options)
  }

  const continueChat = async (room, note = '', options = {}) => {
    const entry = entries.get(room.id)
    if (entry === undefined) throw new Error('房间还没有连上')
    return entry.strategy.continue(entry, store.readRoom(room.id) ?? room, note, options)
  }

  const hostIntent = async (room, text) => {
    const entry = entries.get(room.id)
    if (entry === undefined) throw new Error('房间还没有连上')
    if (typeof entry.strategy.hostIntent !== 'function') throw new Error('这个房型没有聊天主持')
    return entry.strategy.hostIntent(entry, store.readRoom(room.id) ?? room, text)
  }

  const reworkStage = async (room, index, note) => {
    const entry = entries.get(room.id)
    if (entry === undefined) throw new Error('房间还没有连上')
    return entry.strategy.startStage(entry, room, index, { note, rework: true })
  }

  // 并行阶段只重开一个分支，其他成员的工作和证据不动。
  const retryMember = async (room, index, memberId, note) => {
    const entry = entries.get(room.id)
    if (entry === undefined) throw new Error('房间还没有连上')
    return entry.strategy.startStage(entry, room, index, { note, rework: true, only: [memberId] })
  }

  const decideApproval = async (roomId, approvalId, decision) => approvals.decideApproval({
    entry: entries.get(roomId),
    roomId,
    approvalId,
    decision,
    refresh: refreshRoom,
  })

  const expireApprovals = async (roomId, reason, options = {}) => {
    const expired = await approvals.expireApprovals(entries.get(roomId), roomId, reason, options)
    approvals.resumeApprovalPauseIfSettled(roomId)
    return expired
  }

  const answerCard = (roomId, memberId, requestId, message) => approvals.answerCard({
    entry: entries.get(roomId),
    roomId,
    memberId,
    requestId,
    message,
    refresh: refreshRoom,
  })

  // 叫停/继续归基座的 room holds；Lodge 只把成员映射成身体引用。
  const cancelQueued = async (roomId, queueId) => {
    const room = store.readRoom(roomId)
    const chatId = room?.chatRoom?.id
    if (typeof chatId !== 'string' || chatId === '') throw new Error('聊天室还没准备好')
    const result = await surfaces.of(room, leadMemberOf(room)?.id ?? '').cancel({ room, queueId })
    if (result.cancelled === true) {
      const echo = store.readMessages(roomId).find(message => message.meta?.queueId === queueId)
      if (echo !== undefined) {
        store.upsertMessage({
          ...echo,
          meta: { ...echo.meta, queueId: undefined, cancelled: true },
        })
      }
      const entry = entries.get(roomId)
      if (entry !== undefined) await refreshRoom(entry, { force: true })
      emit('room', store.readRoom(roomId) ?? room)
    }
    return result
  }

  const steerQueued = async (roomId, queueId) => {
    const entry = entries.get(roomId)
    if (entry === undefined) throw new Error('房间还没有连上')
    const room = store.readRoom(roomId)
    const chatId = room?.chatRoom?.id
    if (typeof chatId !== 'string' || chatId === '') throw new Error('聊天室还没准备好')
    const result = await engine.steerRoomQueue(chatId, queueId)
    if (result.outcome === 'steered') await refreshRoom(entry, { force: true })
    return result
  }

  const holdMember = async (roomId, memberId, held) => {
    const entry = entries.get(roomId)
    if (entry === undefined) throw new Error('房间还没有连上')
    const room = store.readRoom(roomId)
    if (room === null) throw new Error('房间不存在')
    // 聊天室的“先别说”只改这一轮的发言名单，不动基座群成员。
    if (typeof entry.strategy.muteMember === 'function') {
      return entry.strategy.muteMember(entry, room, memberId, held)
    }
    if (!supportsRuntime(engine, 'holds')) throw new Error('当前版本还不支持叫停成员')
    const member = room.members?.find(item => item.id === memberId)
    const memberRef = member?.body?.ref
    const chatId = room.chatRoom?.id
    if (typeof memberRef !== 'string' || memberRef === '' || typeof chatId !== 'string' || chatId === '') {
      throw new Error('这个成员还没有连上 Lodge 服务')
    }
    await surfaces.of(room, memberId).hold({ room, memberId, held })
    await refreshRoom(entry, { force: true })
    return store.readRoom(roomId) ?? room
  }

  // 没赶上的人话：成员正忙时基座会拒收（409）；这句先落成待发，等它空出来再原样重投。
  const resendPending = async event => {
    const sendId = event.payload?.sendId
    if (typeof sendId !== 'string' || sendId === '') return true
    const room = store.readRoom(event.roomId)
    if (room === null) return true
    const message = store.readMessage(room.id, `optimistic:${sendId}`)
    const pending = message?.meta?.pendingSend
    if (message === null || message === undefined || message.meta?.pending !== true || pending === undefined) return true
    const defer = (ms, reason) => {
      store.deferWork?.(event.id, { availableAt: Date.now() + ms, leaseToken: event.leaseToken })
      // 等待不是失败：不算一次尝试，只是换个到点时间。
      throw Object.assign(new Error(reason), { deferred: true })
    }
    // 等也有个头：成员几个小时都没空，就把这句话摆成没发出去，不再无限等。
    if (Number.isFinite(event.createdAt) && Date.now() - event.createdAt > RESEND_MAX_MS) {
      store.upsertMessage({ ...message, meta: { ...message.meta, pending: false, pendingSend: undefined, sendFailed: true } })
      store.appendMessage(room.id, {
        kind: 'system',
        text: '这句话一直没有发出去（成员一直没空）；再发一遍试试。',
      })
      return true
    }
    const entry = entries.get(room.id)
    if (entry === undefined) defer(2000, '房间还没连上')
    if (entry.baseRoom?.working === true) defer(1500, '成员还在跑')
    if (room.chatRoom === undefined) defer(2000, '房间聊天室还没准备好')
    try {
      const sessionScope = sessionContractOf(room).scope
      const inputGroups = Array.isArray(pending.inputGroups) ? pending.inputGroups : inputGroupsOf(room)
      await engine.sendTurn({
        roomId: room.chatRoom.id,
        text: pending.text,
        sendId,
        mentions: pending.mentions ?? [],
        ...(sessionScope === '' ? {} : { sessionScope }),
        ...(inputGroups.length === 0 ? {} : { inputGroups }),
      })
    } catch (error) {
      if (isBusyRefusal(error)) defer(1500, '成员还在跑')
      throw error
    }
    // 发出去了：这条消息变回普通的人话；基座回显会按 sendId 再对一次。
    const { pendingSend: _pending, pending: _flag, ...rest } = message.meta ?? {}
    echoHumanMessage({ store, roomId: room.id, text: message.text, sendId, meta: rest })
    return true
  }

  // 人说给某位成员的话没赶上（409）：等成员空出来再投一次，等太久就如实标成没发出去。
  const resendToMember = async event => {
    const sendId = event.payload?.sendId
    if (typeof sendId !== 'string' || sendId === '') return true
    const room = store.readRoom(event.roomId)
    if (room === null) return true
    const message = store.readMessage(room.id, `optimistic:${sendId}`)
    const pending = message?.meta?.pendingSend
    if (message === null || message === undefined || message.meta?.pending !== true || pending === undefined) return true
    const defer = (ms, reason) => {
      store.deferWork?.(event.id, { availableAt: Date.now() + ms, leaseToken: event.leaseToken })
      throw Object.assign(new Error(reason), { deferred: true })
    }
    if (Number.isFinite(event.createdAt) && Date.now() - event.createdAt > RESEND_MAX_MS) {
      store.upsertMessage({ ...message, meta: { ...message.meta, pending: false, pendingSend: undefined, sendFailed: true } })
      store.appendMessage(room.id, {
        kind: 'system',
        text: '这句话一直没有发出去（成员一直没空）；再发一遍试试。',
      })
      return true
    }
    const entry = entries.get(room.id)
    if (entry === undefined) defer(2000, '房间还没连上')
    if (entry.baseRoom?.working === true) defer(1500, '成员还在跑')
    try {
      await entry.strategy.sendToMember(entry, room, pending.memberId, pending.text, { ...pending.options, sendId })
    } catch (error) {
      if (isBusyRefusal(error)) defer(1500, '成员还在跑')
      throw error
    }
    const { pendingSend: _pending, pending: _flag, ...rest } = message.meta ?? {}
    echoHumanMessage({ store, roomId: room.id, text: message.text, sendId, meta: rest })
    return true
  }

  // 持久队列到期后按 kind 交给房型；调度器不认识房型，也不认识新的活。
  const handleWork = async event => {
    if (event.kind === 'promise.tick') {
      if (typeof promiseRunner !== 'function') return false
      return await promiseRunner(event)
    }
    if (event.kind === 'email.send') {
      if (typeof emailRunner !== 'function') return false
      return await emailRunner(event)
    }
    if (event.kind === 'approval') {
      await expireApprovals(event.roomId, '确认超时', { approvalId: event.payload?.approvalId ?? null })
      return true
    }
    if (event.kind === 'chat.resend') return await resendPending(event)
    if (event.kind === 'member.resend') return await resendToMember(event)
    const entry = entries.get(event.roomId)
    // 房间还没连上时，租约和聊天轮次都不算失败；attach 会接着续跑。
    if (entry === undefined) {
      // 系统投递要等房间接上再送；别在 attach 之前把消息重试成死信。
      if (event.kind === 'member.deliver') {
        store.deferWork?.(event.id, { availableAt: Date.now() + 5_000, leaseToken: event.leaseToken })
        throw Object.assign(new Error('房间还没连上；等它接上再送'), { deferred: true })
      }
      return event.kind === 'chat.round'
    }
    // 系统投递是跨房型的：工作室、聊天室都从这一条路重投，不能只在一个房型里实现。
    if (event.kind === 'member.deliver') {
      return await handleMemberDelivery({
        store,
        event,
        send: (memberId, text, options) => sendToMember(event.roomId, memberId, text, options),
      })
    }
    const handled = await entry.strategy?.handleWork?.(entry, event)
    return handled === true
  }

  const cancel = async ({ roomId }) => {
    if (!supportsRuntime(engine, 'cancel')) return { cancelled: false, reason: '当前版本还不支持取消回合' }
    const entry = entries.get(roomId)
    if (entry === undefined) return { cancelled: false, reason: '房间还没有连上' }
    const room = store.readRoom(roomId)
    if (room === null) return { cancelled: false, reason: '房间不存在' }
    entry.strategy.cancel(entry)
    try {
      const bases = await engine.rooms()
      const busy = bases.filter(base => (
        base.working === true &&
        ((room.members ?? []).some(member => member.body?.roomRef === base.id) ||
          (room.chatRoom !== undefined && room.chatRoom.id === base.id))
      ))
      if (busy.length === 0) return { cancelled: false, reason: '当前没有正在跑的回合' }
      const results = []
      for (const base of busy) results.push(await engine.cancelTurn({ roomId: base.id }))
      const cancelled = results.filter(result => result.cancelled === true).length
      return cancelled > 0
        ? { cancelled: true, members: busy.length, cancelledMembers: cancelled }
        : { cancelled: false, reason: results.find(result => result.reason)?.reason ?? '现在没有可以取消的回合' }
    } catch (error) {
      return { cancelled: false, reason: String(error?.message ?? error) }
    }
  }

  // 调度器每个 tick 顺手看一眼：active 轮次既没有 open 义务也没有人在等，就落一条事实。
  // 只报不改：业务结论仍归房间，下一步由人或重派决定。
  const checkIdle = async room => {
    const current = store.readRoom(room.id) ?? room
    // 可逆的决策卡到期没人回：按推荐项继续（不可逆的卡不动）。
    const defaulted = await applyDecisionDefault({
      store,
      roomId: room.id,
      room: current,
      sendToMember,
      emit,
    })
    if (defaulted) return true
    // 等待到期只说一次：写一条事实和一句人话，不自动停、不自动重试。
    sweepOverdueWaits({ store, roomId: room.id, room: current })
    // 慢一步、到预算、空转对账都是房型自己的事实（工作室），调度器只负责每拍问一次。
    // 房型已经补了下一步（resume）或落了卡，就不再叠一条“空转”提示。
    let strategyHandled = false
    try {
      const entry = entries.get(room.id)
      strategyHandled = (await entry?.strategy?.checkSlow?.(entry, current)) === true
    } catch {}
    if (strategyHandled) return true
    const idle = idleRoundOf({ room: current })
    if (idle === null) return false
    store.appendMessage(room.id, { kind: 'system', text: '这一步没有在跑，也没有人在等；已记下，稍后处理。' })
    // 报告本身不算活动：touch=false 保留轮次的 updatedAt，idleReportedAt 才能和它相等，
    // 同一份状态只报一次；下一次业务写入刷新 updatedAt，再空转才会再报。
    // 组合视图上的 updatedAt 是房间级字段，轮次的在 workRound 上。
    applyRoundEvents({
      store,
      roomId: room.id,
      touch: false,
      events: [{ type: 'round.idle_surfaced', payload: { ...idle, at: current.workRound?.updatedAt ?? null } }],
    })
    return true
  }

  return {
    start,
    attach,
    attachMember,
    detachMember,
    swapBody: (room, body) => bodySwap.swap(room, body),
    detach,
    retireRoomBots,
    send,
    sendToMember,
    requestReview,
    resolveMerged: (roomId, stageIndex) => {
      const entry = entries.get(roomId)
      return entry === undefined ? null : entry.strategy.resolveMerged?.(entry, stageIndex)
    },
    setConfirmStage: handler => { confirmStage = handler },
    setApplyPlan: handler => { applyPlan = handler },
    setRewindStage: handler => { rewindStage = handler },
    setStopRound: handler => { stopRound = handler },
    setResumeRound: handler => { resumeRound = handler },
    setPromiseRunner: handler => { promiseRunner = handler },
    setEmailRunner: handler => { emailRunner = handler },
    handleWork,
    checkIdle,
    decideApproval,
    expireApprovals,
    answerCard,
    holdMember,
    setMembers: (roomId, ids) => chat.setMembers(roomId, ids),
    cancelQueued,
    steerQueued,
    busyReview: roomId => {
      const entry = entries.get(roomId)
      return entry === undefined ? false : entry.strategy.busyReview(entry)
    },
    dropReview: roomId => {
      const entry = entries.get(roomId)
      return entry === undefined ? false : entry.strategy.dropReview?.(entry) === true
    },
    isAttached: roomId => entries.has(roomId),
    startStage,
    reworkStage,
    retryMember,
    startChat,
    continueChat,
    hostIntent,
    chatRunning: roomId => entries.get(roomId)?.strategy.isRunning?.(entries.get(roomId)) ?? false,
    syncChatMembers: room => chat.syncMembers(room),
    markChatRead: room => chat.markRead(room),
    resume: async (roomId, options) => {
      const entry = entries.get(roomId)
      if (entry === undefined) return
      await entry.strategy.resume(entry, options)
    },
    cancel,
    sync: async roomId => {
      const entry = entries.get(roomId)
      if (entry === undefined) return
      for (const memberId of entry.members.keys()) await sync.syncMember(entry, memberId)
    },
    
  }
}
