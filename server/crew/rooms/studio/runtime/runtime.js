import { createLiveTurns } from './turns.js'
import { appendFriction, frictionEntry, FRICTION_KIND } from '../../../friction.js'
import { deliverToMember } from '../../../surface-delivery.js'
import { leadMemberOf } from '../../../room-members.js'
import { INTERNAL_PROMPT_MARKER } from '../../../internal-prompts.js'
import { systemNotice } from '../../../notices.js'
import { memberDisplayName } from '../../../members/labels.js'
import { foreignReadsOf } from '../acceptance/read-boundary.js'
import { queueGateOf } from '../round-gate.js'
import { queueStudioEffect } from '../effects/queue.js'
import { COMMAND_SOURCE, dispatchCommandOf } from '../command.js'
import { busyBaseDeferral } from '../../../base-busy.js'
import { applyRoundEvents } from '../../../rounds/command.js'
import { WAIT_KIND, closeWaitsOfKind } from '../../../waits.js'
import { refreshRenderCapability } from '../../render-capability.js'
import { syncMemberVision } from '../../../vision.js'
import { SLOW_STALE_MS, slowStageCandidateOf, slowStageOf, slowStageTextOf, slowSteeredTextOf, slowProgressingTextOf, stageBudgetExceededOf } from './slow-stage.js'
import { NEXT_ACTION_MS, nextActionMissingOf, nextActionOf } from './next-action.js'
import { markBlocked } from './blocked-write.js'
import { deliverableStageIndex } from './turn-utils.js'
import { activeDispatchAssignments } from '../../../assignments.js'
import { ROOM_STATE } from '../../../../../shared/states.js'

export { busyBaseDeferral } from '../../../base-busy.js'

// 成员最近一次工具/证据消息的时间：用来区分“还在推进”和“真的停住”。
const lastProgressByMember = messages => {
  const latest = new Map()
  for (const message of Array.isArray(messages) ? messages : []) {
    if (typeof message?.authorId !== 'string') continue
    if (message.kind !== 'activity' && message.kind !== 'evidence') continue
    const ts = Number(message.ts)
    if (!Number.isFinite(ts)) continue
    latest.set(message.authorId, Math.max(latest.get(message.authorId) ?? 0, ts))
  }
  return latest
}

// 正在跑的执行官：这一步有交接、又被基座标成 working 的那几位；验收员不在其中。
const runningExecutorsOf = (store, room, stageIndex) => {
  const busy = new Set(Array.isArray(room?.busyMembers) ? room.busyMembers : [])
  if (busy.size === 0) return []
  const ids = activeDispatchAssignments(store, room.id, stageIndex)
    .map(assignment => assignment.toMemberId)
    .filter(memberId => busy.has(memberId))
  return [...new Set(ids)]
}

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

  // 派发的唯一执行器：内联队列和调度器都只把命令交到这里，旧拍检查也只看命令。
  const runDispatch = async (entry, room, command) => {
    const beat = command.beat
    if (command.rework && typeof beat?.message === 'string' && beat.message !== '') {
      const latest = [...store.readMessages(room.id)].reverse().find(message => (
        message?.kind === 'rework' && (message.meta?.stage ?? 0) === command.stageIndex
      ))
      if (typeof latest?.id === 'string' && latest.id !== beat.message) {
        store.appendEvent?.(room.id, 'work.dropped', {
          kind: 'studio.dispatch',
          reason: 'stale-rework',
          beat: beat.message,
          latest: latest.id,
        })
        return
      }
    }
    await startStageFresh(entry, room, command.stageIndex, command.rework
      ? {
        rework: true,
        note: command.note,
        source: command.source,
        beat: command.beat,
        ...(command.only.length > 0 ? { only: command.only } : {}),
        ...(Array.isArray(command.focusClauseIds) && command.focusClauseIds.length > 0
          ? { focusClauseIds: command.focusClauseIds }
          : {}),
      }
      : {})
  }

  // 队列的唯一执行入口：调度器和内联入队都走这一份，不再各写一套门/重试。
  const handleWorkFor = async (entry, event) => {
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
      let command = null
      try {
        command = dispatchCommandOf(event.payload ?? {})
      } catch {
        return false
      }
      // 旧拍检查在 runDispatch 里；这里只负责过门和基座忙时推迟。
      return runEffect(() => runDispatch(entry, room, command))
    }
    if (event.kind === 'studio.review') {
      const stageIndex = event.payload?.stageIndex
      if (!Number.isInteger(stageIndex) || stageIndex < 0) return false
      return runEffect(() => entry.turns.requestReview(stageIndex))
    }
    return false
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
        // 内联入队和外部效果共用同一个入队助手；执行仍只走 handleWorkFor。
        queueWork: async (params = {}) => {
          const current = store.readRoom(room.id) ?? room
          const roundId = current.workRound?.id ?? current.activeRoundId ?? null
          if (roundId === null) return false
          let command = null
          try {
            command = dispatchCommandOf(params)
          } catch {
            return false
          }
          const result = await queueStudioEffect({
            store,
            live: { handleWork: event => handleWorkFor(entry, event) },
            roomId: room.id,
            roundId,
            actor: command.actor,
            kind: 'studio.dispatch',
            payload: command,
            dedupeKey: params.dedupeKey ?? null,
            fallback: () => runDispatch(entry, store.readRoom(room.id) ?? current, command),
          })
          return result.handled === true || result.queued === true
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
    dropReview: entry => entry.turns.dropReview(),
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
      applyRoundEvents({
        store,
        roomId: entry.roomId,
        events: [{
          type: 'stage.updated',
          payload: {
            fields: {
              frictions: appendFriction(room.frictions, frictionEntry({
                stage: deliverableStageIndex(room),
                memberId: actor.id,
                kind: FRICTION_KIND.readBoundary,
                detail,
              })),
            },
          },
        }],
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
    // 调度器每拍问一次：慢不慢、到没到预算、下一步还在不在。
    // 慢只报一次；到硬预算落超时卡；四类下一步都没有时补一次 resume。
    checkSlow: async (entry, room) => {
      const current = store.readRoom(room.id) ?? room
      // 停下的房间不再计时：暂停/停止之后，慢提示和超时卡都不该继续长出来。
      if (current.state === ROOM_STATE.paused || current.state === ROOM_STATE.stopped) return false
      const now = Date.now()
      // 1) 硬预算：到线就停成一张卡，别静默等外部超时。
      const budget = stageBudgetExceededOf(current, now)
      if (budget !== null && (current.blocked === null || current.blocked === undefined)) {
        markBlocked({
          store,
          roomId: current.id,
          emit,
          stage: budget.index,
          reason: 'timeout',
          text: `这一步已经用了 ${Math.max(1, Math.round(budget.elapsedMs / 60_000))} 分钟，超过这一步的时间预算；先停下。`,
          preserve: ['timeout'],
        })
        // 停下就是真的停：复核那一拍和等待一起作废，仍在跑的回合收口，
        // 否则人点“再试一次”会被一句“验收员还在看”挡住。
        if (typeof entry?.turns?.dropReview === 'function') entry.turns.dropReview()
        closeWaitsOfKind({ store, roomId: current.id, kind: WAIT_KIND.dispatch, stage: budget.index, reason: 'timeout' })
        closeWaitsOfKind({ store, roomId: current.id, kind: WAIT_KIND.review, stage: budget.index, reason: 'timeout' })
        for (const memberId of Array.isArray(current.busyMembers) ? current.busyMembers : []) {
          const ref = (current.members ?? []).find(member => member.id === memberId)?.body?.ref
          if (typeof ref !== 'string' || ref === '' || typeof engine?.interruptBot !== 'function') continue
          void engine.interruptBot(ref, {}).catch(() => {})
        }
        store.appendEvent?.(current.id, 'stage.budget_exceeded', { stage: budget.index, elapsedMs: budget.elapsedMs })
        return true
      }
      // 2) 慢提示：只报一次。有人在跑就先让它把现在的产物交回，而不是继续精修到超时。
      let slow = null
      if (slowStageCandidateOf(current, now) !== null) {
        slow = slowStageOf({
          room: current,
          messages: typeof store.readMessages === 'function' ? store.readMessages(current.id) : [],
          now,
        })
        if (slow !== null) {
          const steering = runningExecutorsOf(store, current, slow.index)
          const messages = typeof store.readMessages === 'function' ? store.readMessages(current.id) : []
          const latest = lastProgressByMember(messages)
          const progressing = steering.filter(memberId => {
            const at = latest.get(memberId)
            return Number.isFinite(at) && now - at < SLOW_STALE_MS
          })
          const stalled = steering.filter(memberId => !progressing.includes(memberId))
          for (const memberId of stalled) {
            const ref = (current.members ?? []).find(member => member.id === memberId)?.body?.ref
            if (typeof ref !== 'string' || ref === '') continue
            if (typeof engine?.interruptBot !== 'function') continue
            // 收成“没交回”，不是“失败”：下一回合只补交，交回之后照常验收。
            void engine.interruptBot(ref, { outcome: 'incomplete' }).catch(() => {})
          }
          const text = steering.length === 0
            ? slowStageTextOf(slow.elapsedMs)
            : stalled.length > 0 ? slowSteeredTextOf(slow.elapsedMs) : slowProgressingTextOf(slow.elapsedMs)
          systemNotice({
            store,
            roomId: current.id,
            text,
            meta: {
              slowStage: slow.index,
              slowFrom: slow.startedAt,
              ...(stalled.length === 0 ? {} : { steer: stalled }),
              ...(progressing.length === 0 ? {} : { progressing }),
            },
          })
          store.appendEvent?.(current.id, 'stage.slow', {
            stage: slow.index,
            elapsedMs: slow.elapsedMs,
            ...(stalled.length === 0 ? {} : { steer: stalled }),
            ...(progressing.length === 0 ? {} : { progressing }),
          })
        }
      }
      // 3) 空转对账：没有在跑/等待/卡/排队时，把下一步补上。
      const queue = typeof store.readWork === 'function' ? (store.readWork(current.id) ?? []) : []
      // 同一个回合出现两类以上下一步是平台 bug：记事实，不猜哪一个对。
      const derived = nextActionOf({ room: current, queue, now })
      if (derived.conflict) {
        store.appendEvent?.(current.id, 'room.next_action_conflict', {
          kinds: [...new Set(derived.actions.map(item => item.kind))],
        })
      }
      const missing = nextActionMissingOf({ room: current, queue, now })
      if (missing !== null && typeof entry?.turns?.resume === 'function') {
        const last = Number(entry.lastReconcileAt ?? 0)
        if (now - last >= NEXT_ACTION_MS) {
          entry.lastReconcileAt = now
          store.appendEvent?.(current.id, 'room.next_action_missing', {
            stage: missing.stageIndex,
            completionPending: missing.completionPending === true,
            idleFor: missing.idleFor,
          })
          await entry.turns.resume({ reason: 'next-action' })
          // 对账补没补上，要用同一份派生再看一次：补上了才算处理；
          // 没补上要把事实留下，让空转报告和诊断看得见平台没接住，而不是静默吞掉。
          const after = store.readRoom(current.id) ?? current
          const queueAfter = typeof store.readWork === 'function' ? (store.readWork(current.id) ?? []) : []
          const still = nextActionMissingOf({ room: after, queue: queueAfter, now: Date.now() })
          if (still === null) return true
          store.appendEvent?.(current.id, 'room.next_action_unrepaired', {
            stage: still.stageIndex,
            completionPending: still.completionPending === true,
            idleFor: still.idleFor,
          })
          return slow !== null
        }
      }
      return slow !== null
    },
    sendToMember: (entry, room, memberId, text, options = {}) => sendMember(room.id, room, memberId, text, options),

    // 持久队列到期后执行的工作室效果；调度器不认识阶段，只按 kind 交回来。
    handleWork: (entry, event) => handleWorkFor(entry, event),
  }
}
