import { createLiveTurns } from './turns.js'
import { appendFriction, frictionEntry, FRICTION_KIND } from '../../../friction.js'
import { deliverToMember } from '../../../surface-delivery.js'
import { leadMemberOf } from '../../../room-members.js'
import { INTERNAL_PROMPT_MARKER } from '../../../internal-prompts.js'
import { systemNotice } from '../../../notices.js'
import { memberDisplayName } from '../../../members/labels.js'
import { foreignReadsOf } from '../acceptance/read-boundary.js'
import { queueGateOf } from '../round-gate.js'
import { busyBaseDeferral } from '../../../base-busy.js'
import { applyRoundChange } from '../../../rounds/command.js'
import { refreshRenderCapability } from '../../render-capability.js'
import { syncMemberVision } from '../../../vision.js'
import { slowStageCandidateOf, slowStageOf, slowStageTextOf } from './slow-stage.js'
import { deliverableStageIndex } from './turn-utils.js'

export { busyBaseDeferral } from '../../../base-busy.js'

// 工作室上下文运行时：阶段派发、执行、验收、重做和确认都走群聊 @，没有讨论轮次。
export const createStudioRuntime = ({
  store,
  engine,
  emit,
  ports,
  approvals,
  refreshRoom,
  setMembers = null,
  confirmStage = null,
  applyPlan = null,
  rewindStage = null,
  stopRound = null,
  resumeRound = null,
  onSendTurn = null,
}) => {
  const sendMember = async (roomId, room, memberId, text, options = {}) => {
    // 等卡期间只有规划师在基座群聊里；第一次派活给其他成员时再把全员放回来。
    const current = store.readRoom(roomId) ?? room
    const target = (current.members ?? []).find(member => member.id === memberId)
    const ids = (current.members ?? []).map(member => member.id)
    if (
      typeof setMembers === 'function' &&
      target?.role !== 'lead' &&
      current.pendingDecision?.status !== 'open' &&
      ids.length > 0
    ) {
      await setMembers(roomId, ids)
    }
    const delivered = await deliverToMember({
      engine,
      store,
      roomId,
      room,
      memberId,
      text,
      ...options,
    })
    // 送出即预期一个回合：没有心跳时监督面才能发现“派工没有回合”。
    if (typeof onSendTurn === 'function') {
      onSendTurn({
        roomId,
        memberId,
        sendId: typeof options?.sendId === 'string' ? options.sendId : '',
      })
    }
    return delivered
  }

  // 派发/复核前对一次基座能力：房间生命周期里基座可能装了浏览器或换了机器。
  // 读不到就保留旧事实；变了才写回，任务包和提示词读到的就是这一轮的事实。
  const refreshRoomCapabilities = async room => {
    let fresh = store.readRoom(room.id) ?? room
    try {
      if (typeof ports.renderInfo === 'function') {
        fresh = refreshRenderCapability({ store, room: fresh, info: await ports.renderInfo() }) ?? fresh
      }
    } catch {}
    // 老成员的图片能力也要跟着引擎事实走：新房间建好后再探测到的能力，不能只停在引擎上。
    try {
      if (typeof engine?.instances === 'function') {
        const instances = await engine.instances()
        fresh = syncMemberVision({ store, roomId: fresh.id, instances }) ?? fresh
      }
    } catch {}
    return fresh
  }

  const startStageFresh = async (entry, room, index, options = {}) => {
    const fresh = await refreshRoomCapabilities(room)
    return entry.turns.startStage(fresh, index, options)
  }

  return {
    owns: typeId => typeId === 'studio',

    create(entry, room) {
      entry.voicePending = false
      // 规划师自己的话：只投递，不等它开口。这句话是对重做的解释，不是控制；
      // 等它只会多一个回合和最多 90 秒，派活本身已经带着退回理由。
      const askPlanner = prompt => {
        const current = store.readRoom(room.id) ?? room
        const lead = leadMemberOf(current)
        if (lead === undefined || lead === null) return Promise.reject(new Error('房间没有规划师'))
        entry.voicePending = true
        return sendMember(room.id, current, lead.id, `${prompt}\n${INTERNAL_PROMPT_MARKER}`, { intent: 'handoff', from: 'you' })
          .catch(error => {
            // 没送出去就不会有旁白回合要跳过。
            entry.voicePending = false
            throw error
          })
      }
      entry.turns = createLiveTurns({
        store,
        engine,
        roomId: room.id,
        emit,
        sendToMember: (memberId, text, options = {}) => sendMember(room.id, room, memberId, text, options),
        askPlanner,
        files: ports.files,
        screenshots: ports.screenshots ?? null,
        attachments: ports.attachments ?? null,
        // 每次派发/复核都重写成员环境：门禁靠它找基座和渲染器，能力事实每回合刷新。
        memberEnv: ports.workspace?.writeMemberEnv ?? null,
        refreshCapabilities: refreshRoomCapabilities,
        writeDiagnostic: ports.roomFiles?.writeDiagnostic,
        confirmStage,
        applyPlan,
        rewindStage,
        stopRound,
        resumeRound,
        setMembers,
        // 返工/退回的效果走持久队列：先写事实和 work_item，再当场跑一次；失败留队重试。
        queueWork: async ({ stageIndex, rework = false, note = '', only = null, dedupeKey = null } = {}) => {
          const current = store.readRoom(room.id) ?? room
          const roundId = current.workRound?.id ?? current.activeRoundId ?? null
          if (roundId === null) return false
          const queued = store.appendFacts?.({
            roomId: room.id,
            roundId,
            actor: 'verifier',
            effects: [{ kind: 'studio.dispatch', payload: { stageIndex, rework, note, only }, dedupeKey }],
          })
          const effect = queued?.effects?.[0]
          if (effect === undefined) return false
          // 当场执行也先领租约：和调度器、效果队列共用同一个 token 收口。
          const claimed = store.claimWork?.(room.id, {
            id: effect.id,
            countAttempt: false,
            now: Math.max(Date.now(), Number(effect.availableAt) || 0),
          })
          if (claimed === null || claimed === undefined) return false
          // 内联执行也是队列的一种：到点再核对一次房间，等人/暂停时推迟，
          // 旧轮次的动作直接丢弃。不能只让调度器 handleWork 过门。
          const gate = queueGateOf({
            // 领完租约再看一眼最新房间：这期间房间可能刚被人暂停或换了轮次。
            room: store.readRoom(room.id) ?? current,
            event: { kind: 'studio.dispatch', roundId, payload: { stageIndex } },
          })
          if (gate?.defer !== undefined) {
            if (typeof store.deferWork === 'function') {
              store.deferWork(claimed.id, {
                availableAt: Date.now() + 30_000,
                leaseToken: claimed.leaseToken,
              })
            } else {
              store.failWork?.(claimed.id, `房间在等人（${gate.defer}）；稍后再来`, {
                leaseToken: claimed.leaseToken,
              })
            }
            return false
          }
          if (gate?.drop !== undefined) {
            store.completeWork?.(claimed.id, { leaseToken: claimed.leaseToken })
            store.appendEvent?.(room.id, 'work.dropped', { kind: 'studio.dispatch', reason: gate.drop })
            return true
          }
          try {
            await startStageFresh(entry, store.readRoom(room.id) ?? current, stageIndex, rework
              ? { rework: true, note, ...(Array.isArray(only) && only.length > 0 ? { only } : {}) }
              : {})
            store.completeWork?.(claimed.id, { leaseToken: claimed.leaseToken })
            return true
          } catch (error) {
            store.failWork?.(claimed.id, error?.message ?? error, { leaseToken: claimed.leaseToken })
            return false
          }
        },
        expireCards: () => {
          const task = approvals.expireApprovals(entry, room.id, '这一步已经重做了')
          if (task !== undefined && task !== null && typeof task.catch === 'function') task.catch(() => {})
        },
      })
      // 已落证据的回合在重启后会被基座历史重放；先标记，避免重复采集。
      entry.turns.seed(store.readMessages(room.id), store.readEvents?.(room.id, 500) ?? [])
    },

    detach: entry => { entry.turns?.dispose?.() },

    captureTurn: (entry, message) => {
      const lead = leadMemberOf(store.readRoom(entry.roomId) ?? {})
      // authorRef 是基座的成员引用，成员身上对应的是 body.ref；body.roomRef 是房间 id，永远对不上。
      // 旁白回合没有交任何判定才算旁白：同一条回合里交了判定，仍要走正常采集，不能吞掉。
      const submissions = Array.isArray(message?.turn?.receipt?.submissions)
        ? message.turn.receipt.submissions
        : []
      const voiceTurn = entry.voicePending === true &&
        lead?.body?.ref === message.authorRef &&
        submissions.length === 0
      if (voiceTurn) {
        entry.voicePending = false
        return
      }
      return entry.turns.captureTurn(message.turn, message.authorRef)
    },
    busyReview: entry => entry.turns.busyReview(),
    acceptsDelta: false,

    // 群里每出现一次工具调用就查一次路径：读到别人的工作副本，当场停住这一轮并叫停这位成员。
    toolGuard: (entry, room, message) => {
      const call = {
        name: message.tool?.name,
        step: message.tool?.step,
        input: message.tool?.input,
      }
      const actor = (room.members ?? []).find(member => member.body?.ref === message.authorRef)
      if (actor === undefined) return
      const foreign = foreignReadsOf({ calls: [call], room, memberId: actor.id, membersOnly: true })
      if (foreign.length === 0) return
      const detail = foreign.slice(0, 3).map(item => `${item.path}（${item.root}）`).join('、')
      store.appendMessage(entry.roomId, {
        kind: 'system',
        text: `${memberDisplayName(room, actor.id)} 读了别人的工作副本：${detail}；已经停下它，这一轮用其余人的结果继续。`,
      })
      // 摩擦账本：被边界拦下的事留一条，放宽要有据可查。
      applyRoundChange(store, entry.roomId, current => {
        current.frictions = appendFriction(current.frictions, frictionEntry({
          stage: deliverableStageIndex(room),
          memberId: actor.id,
          kind: FRICTION_KIND.readBoundary,
          detail,
        }))
        return { events: [] }
      })
      // 约束落在副作用上：停的是这位成员这一次回合，不是整步。整步是否真的停住，由后面没有可用结果时自己说话。
      if (typeof engine.interruptBot === 'function' && typeof actor.body?.ref === 'string' && actor.body.ref !== '') {
        void engine.interruptBot(actor.body.ref, {}).catch(() => {})
      }
      emit?.('room', store.readRoom(entry.roomId) ?? room)
    },

    permissionCard: async (entry, memberId, message, chat) => {
      try {
        await approvals.answerPermission(entry, memberId, message, refreshRoom, { sessionRef: chat.sessionRef })
      } catch (error) {
        systemNotice({ store, roomId: entry.roomId, text: '有一步确认没能处理；待处理。', error })
      }
    },

    resume: async (entry, options) => {
      // 上一次唤醒没等到旁白：接回后先把这个标记清掉，别吞了规划师真正的决定。
      entry.voicePending = false
      await entry.turns.resume(options)
    },

    start: async () => { throw new Error('工作室没有讨论流程') },
    continue: async () => { throw new Error('工作室没有继续讨论') },
    cancel: () => {},
    isRunning: () => false,

    requestReview: async (entry, stage) => entry.turns.requestReview(stage),
    resolveMerged: async (entry, stage) => entry.turns.resolveMerged(stage),
    startStage: (entry, room, index, options = {}) => startStageFresh(entry, room, index, options),
    // 调度器每拍问一次：这一步是不是比预期慢。只报一条事实，不自动停人。
    checkSlow: (entry, room) => {
      const current = store.readRoom(room.id) ?? room
      // 先做便宜的阈值判断；没到阈值就不读消息。
      if (slowStageCandidateOf(current, Date.now()) === null) return false
      const slow = slowStageOf({
        room: current,
        messages: typeof store.readMessages === 'function' ? store.readMessages(current.id) : [],
        now: Date.now(),
      })
      if (slow === null) return false
      systemNotice({
        store,
        roomId: current.id,
        text: slowStageTextOf(slow.elapsedMs),
        meta: { slowStage: slow.index, slowFrom: slow.startedAt },
      })
      store.appendEvent?.(current.id, 'stage.slow', { stage: slow.index, elapsedMs: slow.elapsedMs })
      return true
    },
    sendToMember: (entry, room, memberId, text, options = {}) => sendMember(room.id, room, memberId, text, options),

    // 持久队列到期后执行的工作室效果；调度器不认识阶段，只按 kind 交回来。
    handleWork: async (entry, event) => {
      const room = store.readRoom(event.roomId) ?? null
      if (room === null) return false
      // 到点再核对一次房间：停轮、重开、退回、决策卡都会让旧动作过期；
      // 过期的直接丢，等人在场的推迟，不能把执行官派进一个已经不等它的房间。
      if (event.kind === 'studio.dispatch' || event.kind === 'studio.review') {
        const gate = queueGateOf({ room, event })
        if (gate?.defer !== undefined) {
          store.deferWork?.(event.id, { availableAt: Date.now() + 30_000, leaseToken: event.leaseToken })
          throw Object.assign(new Error(`房间在等人（${gate.defer}）；稍后再来`), { deferred: true })
        }
        if (gate?.drop !== undefined) {
          store.completeWork?.(event.id, { leaseToken: event.leaseToken })
          store.appendEvent?.(room.id, 'work.dropped', { kind: event.kind, reason: gate.drop })
          return true
        }
      }
      // 基座群聊回合还在跑：换个到点时间再来，这一拍不算尝试，也不把交接记成失败。
      const runEffect = async action => {
        try {
          await action()
          return true
        } catch (error) {
          const availableAt = busyBaseDeferral({ error, createdAt: event.createdAt })
          if (availableAt === null) throw error
          store.deferWork?.(event.id, { availableAt, leaseToken: event.leaseToken })
          throw Object.assign(new Error('基座群聊还在跑；等它空出来再派'), { deferred: true })
        }
      }
      if (event.kind === 'studio.dispatch') {
        const stageIndex = event.payload?.stageIndex
        if (!Number.isInteger(stageIndex) || stageIndex < 0) return false
        const rework = event.payload?.rework === true
        const note = typeof event.payload?.note === 'string' ? event.payload.note : ''
        const only = Array.isArray(event.payload?.only) && event.payload.only.length > 0 ? event.payload.only : null
        return runEffect(() => startStageFresh(
          entry,
          room,
          stageIndex,
          rework ? { rework: true, note, ...(only === null ? {} : { only }) } : {},
        ))
      }
      if (event.kind === 'studio.review') {
        const stageIndex = event.payload?.stageIndex
        if (!Number.isInteger(stageIndex) || stageIndex < 0) return false
        return runEffect(() => entry.turns.requestReview(stageIndex))
      }
      return false
    },
  }
}
