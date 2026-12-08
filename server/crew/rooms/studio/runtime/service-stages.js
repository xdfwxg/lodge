import { blockedEventOf, blockedOf } from '../block.js'
import { evidenceView } from '../../../evidence.js'
import { activeDispatchAssignments, closeAssignment } from '../../../assignments.js'
import { compactRoom } from '../../../assignment-history.js'
import { fail, ok } from '../../../result.js'
import { reworkFloor } from '../acceptance/verifiers.js'
import { memberDisplayName } from '../../../members/labels.js'
import { systemNotice } from '../../../notices.js'
import { verdictPassed } from '../../../../../shared/judgment.js'
import { stepHeadingAt } from '../../../../../shared/step-label.js'
import { isWorkStage } from '../runtime/turn-utils.js'
import { appendHumanContext } from '../../../human-context.js'
import { ROOM_STATE, STAGE_STATE } from '../../../../../shared/states.js'
import { passStage, rewindTo } from '../plan/stage-transitions.js'
import { decideAccept, decideRetry, decideRework, decideRewind } from '../plan/stage-commands.js'
import { queueStudioEffect } from '../effects/queue.js'
import { COMMAND_SOURCE, dispatchCommandOf } from '../command.js'
import { applyRoundChange } from '../../../rounds/command.js'
import { COMMAND_BY } from '../../../../../shared/studio-commands.js'
import { roundGateOf } from '../round-gate.js'

export const createServiceStages = ({ store, live, emit, completeRoom, roomFiles, workspace = null }) => {
  const { readMessages, readEvidence, appendMessage } = store

  // 阶段推进或重做后，旧尝试的确认卡不再等人；拒绝基座卡并把记录标成过期。
  const expireCards = (roomId, reason) => {
    const task = live?.expireApprovals?.(roomId, reason)
    if (task !== undefined && task !== null && typeof task.catch === 'function') task.catch(() => {})
  }

  // 退回/重做会作废从某一步起的整段义务：不只收口有 assignment 的那几条，
  // 完成时留下的 open 复核义务也要一起收口。
  const closeStageObligations = (roomId, roundId, fromStage, type) => {
    if (typeof roundId !== 'string' || roundId === '') return
    const current = typeof store.readRoom === 'function' ? store.readRoom(roomId) : null
    const obligations = Array.isArray(current?.workRound?.obligations) ? current.workRound.obligations : []
    const facts = obligations
      .filter(item => Number(item?.stage) >= fromStage && (item?.state === 'open' || item?.state === 'assigned'))
      .map(item => ({
        type,
        idempotencyKey: `obligation:${item.id}:${type}:stage-${fromStage}`,
        payload: { obligationId: item.id, state: type === 'obligation.rewound' ? 'rewound' : 'failed' },
      }))
    if (facts.length === 0) return
    try {
      store.appendFacts?.({ roomId, roundId, actor: 'you', facts })
    } catch (error) {
      systemNotice({ store, roomId, text: '旧义务没能收口；这一步照常继续。', error, show: false })
    }
  }

  // 阶段变成 active 的那一刻记下 HEAD：验收和交付不再依赖派发路径有没有调 startStage。
  const rememberStageBase = (room, index) => {
    if (workspace === null || typeof workspace.provider !== 'function') return room
    if (typeof room.repoPath !== 'string' || room.repoPath === '') return room
    try {
      const provider = workspace.provider(room)
      const base = provider.head?.({ path: room.repoPath })
      // 非 git 工作区没有 HEAD；同一刻记下文件清单，交付时才能算包外改动。
      const manifest = typeof provider.manifest === 'function'
        ? provider.manifest({ path: room.repoPath })
        : null
      const baseStored = typeof base === 'string' && base !== '' && room.stageBases?.[index] === base
      const manifestStored = !Array.isArray(manifest) || Array.isArray(room.stageBaseManifests?.[index])
      if ((typeof base !== 'string' || base === '') && !Array.isArray(manifest)) return room
      if (baseStored && manifestStored) return room
      const saved = applyRoundChange(store, room.id, current => {
        let changed = false
        if (typeof base === 'string' && base !== '' && current.stageBases?.[index] !== base) {
          current.stageBases = { ...(current.stageBases ?? {}), [index]: base }
          changed = true
        }
        if (Array.isArray(manifest) && !Array.isArray(current.stageBaseManifests?.[index])) {
          current.stageBaseManifests = { ...(current.stageBaseManifests ?? {}), [index]: manifest }
          changed = true
        }
        return changed ? { events: [] } : null
      })
      return saved ?? room
    } catch {
      return room
    }
  }

  const stageConclusion = (room, stage, index, next) => {
    const messages = readMessages(room.id)
    const floor = reworkFloor(messages, index)
    const evidence = evidenceView(messages).resultForStage(index, { after: floor })
    const verdicts = messages
      .filter(message => (
        message.kind === 'verdict' &&
        (message.meta?.stage ?? 0) === index &&
        (message.seq ?? 0) > floor
      ))
      .slice(-5)
      .map(message => ({
        name: memberDisplayName(room, message.authorId),
        pass: verdictPassed(message),
      }))
    return {
      kind: 'stage_conclusion',
      authorId: 'system',
      text: `${stepHeadingAt(room.stages, index, { title: stage.title }) || '这一步'}已确认通过`,
      meta: {
        stage: index,
        title: stage.title,
        files: Array.isArray(evidence?.meta?.files) ? evidence.meta.files : [],
        verdicts,
        next: next >= 0 ? room.stages[next]?.title ?? null : null,
      },
    }
  }

  const accept = (room, body) => {
    const decision = decideAccept({
      room,
      body,
      messages: readMessages(room.id),
      evidence: readEvidence?.(room.id),
    })
    if (decision.ok !== true) {
      // 交付自身的 blocker 不能停在“等人签收”：落成房间的停因，让人看到能处理的那一句。
      const blockers = Array.isArray(decision.blockers) ? decision.blockers : []
      if (blockers.length > 0) {
        const stageIndex = Number.isInteger(body?.stage)
          ? body.stage
          : (Array.isArray(room.stages) ? room.stages.findIndex(stage => stage.state === STAGE_STATE.active) : -1)
        if (stageIndex >= 0) {
          const blocked = applyRoundChange(store, room.id, current => {
            current.blocked = blockedOf({
              stage: stageIndex,
              reason: 'delivery',
              text: String(decision.text ?? '').slice(0, 500),
              at: Date.now(),
            })
            return { events: [blockedEventOf({ stage: stageIndex, reason: 'delivery' })] }
          })
          if (blocked !== null) emit?.('room', blocked)
        }
      }
      // blocker 代码跟着失败一起交回：调用方（收口、界面）按原因决定下一步。
      return fail(decision.code, decision.text, Array.isArray(decision.blockers) ? { blockers: decision.blockers } : null)
    }
    if (decision.action === 'complete') {
      const completed = completeRoom(room) ?? room
      emit('room', completed)
      return ok({ room: completed })
    }
    if (decision.action === 'return') return ok({ room })
    const { index, by, auto, gate } = decision
    let next = -1
    let mergedFinal = -1
    let transitionError = null
    const updated = applyRoundChange(store, room.id, current => {
      // 阶段怎么往前走只有 stage-transitions.js 一处说了算。
      const moved = passStage(current, index, { by })
      if (moved === null) {
        // 这一步已经不 active 了（双击签收、另一条路径先走完）：说清楚，不要报成“没有这个房间”。
        transitionError = '这一步已经不在等你确认了；刷新后再看。'
        return null
      }
      next = moved.next
      mergedFinal = moved.mergedFinal
      return { events: moved.events }
    })
    if (transitionError !== null) return fail('conflict', transitionError)
    if (updated === null) return fail('not_found', '没有这个房间')
    if (gate?.released === true) {
      // 放行是人的决定，不是验收通过：留一条记录，验收员的退回原样保留。
      appendMessage(room.id, {
        kind: 'system',
        text: '人已放行这一步：验收员退回过，按人的决定继续；退回记录保留在房间里。',
        meta: { kind: 'human_release', stage: index },
      })
      store.appendEvent?.(room.id, 'stage.human_release', { stage: index })
    }
    room = updated
    // 新阶段从这一刻的 HEAD 起算；不依赖派发路径有没有走到 startStage。
    if (next >= 0) room = rememberStageBase(room, next)
    if (!room.demo) roomFiles.writeGoal(room)
    emit('room', room)
    expireCards(room.id, '这一步已经过了')
    if (next >= 0) appendMessage(room.id, stageConclusion(room, room.stages[index], index, next))
    for (const assignment of activeDispatchAssignments(store, room.id, index)) {
      closeAssignment(store, assignment.id, 'passed')
    }
    compactRoom(store, room.id)
    // 工作室的顶层房间也要收尾：最后一步通过就生成交付记录、写记忆。
    const completes = next < 0
    const finalRoom = completes ? completeRoom(room) ?? room : room
    if (auto && completes) {
      appendMessage(room.id, {
        kind: 'system',
        text: '验收通过，已自动交付；你可以打开结果抽查。',
        meta: { kind: 'gate', stage: index, by, auto: true },
      })
    }
    // 下一步由系统直接派发；规划师不需要在群里 @ 人。最后一步通过就是句号。
    if (next >= 0 && room.live === true && typeof live?.startStage === 'function') {
      const gate = roundGateOf({
        room,
        action: 'dispatch',
        by: COMMAND_BY.SYSTEM,
        stageIndex: next,
      })
      if (gate.ok !== true) {
        systemNotice({ store, roomId: room.id, text: `这一步过了，但下一步没有开始：${gate.text}` })
      } else {
        const roundId = room.workRound?.id ?? room.activeRoundId ?? null
        // 同一阶段被退回再通过是新的一次推进：去重键跟着这一次通过的时刻走，
        // 不能只按阶段号，否则第二次通过会被上一次的 done 效果挡住。
        const passedAt = updated.stages?.[index]?.passedAt ?? Date.now()
        // 通过判定是在验收员回合里落下的，基座群聊可能还没空出来。
        // 走持久效果：当场送不出去就留队，空出来再派，不能把新阶段留在“active 但没人开工”。
        void queueStudioEffect({
          store,
          live,
          roomId: room.id,
          roundId,
          kind: 'studio.dispatch',
          payload: dispatchCommandOf({ stageIndex: next, source: COMMAND_SOURCE.PLATFORM }),
          dedupeKey: `studio.dispatch:${roundId ?? ''}:${next}:advance:${index}:${passedAt}`,
          fallback: () => live.startStage(room, next),
        }).then(queued => {
          if (queued.handled !== true && queued.queued !== true) {
            systemNotice({ store, roomId: room.id, text: '这一步过了，但下一步没能开始；待处理。' })
          }
        }).catch(error => {
          systemNotice({ store, roomId: room.id, text: '这一步过了，但下一步没能开始；待处理。', error })
        })
      }
    }
    return ok({ room: finalRoom, ...(gate?.released === true ? { released: true } : {}) })
  }

  // 重试是重做的一种：不要求人再写一段原因，直接按当前目标再跑一次。
  // 带 memberId 时只重开这条并行分支，兄弟分支的证据和结果保留。
  const retry = (room, body) => {
    const index = Number(body?.stage)
    const branchMemberIds = activeDispatchAssignments(store, room.id, index).map(item => item.toMemberId)
    const decision = decideRetry({ room, body, branchMemberIds, at: Date.now() })
    if (decision.ok !== true) return fail(decision.code, decision.text)
    if (decision.action === 'rework') return rework(room, { ...body, note: decision.note })
    const message = appendMessage(room.id, decision.message)
    appendHumanContext({ store, roomId: room.id, ...decision.context })
    if (room.live === true && typeof live.retryMember === 'function') {
      const roundId = room.workRound?.id ?? room.activeRoundId ?? null
      void queueStudioEffect({
        store,
        live,
        roomId: room.id,
        roundId,
        actor: 'you',
        kind: 'studio.dispatch',
        payload: dispatchCommandOf({
          stageIndex: decision.index,
          rework: true,
          note: decision.note,
          source: COMMAND_SOURCE.YOU,
          only: [decision.memberId],
          ...(message?.id === undefined ? {} : { beat: { message: message.id } }),
        }),
        dedupeKey: `studio.dispatch:${roundId ?? ''}:${decision.index}:retry:${message?.id ?? Date.now()}`,
        fallback: () => live.retryMember(room, decision.index, decision.memberId, decision.note),
      }).then(queued => {
        if (queued.handled !== true && queued.queued !== true) {
          systemNotice({ store, roomId: room.id, text: '这一分支没能重试；待处理。' })
        }
      }).catch(error => {
        systemNotice({ store, roomId: room.id, text: '这一分支没能重试；待处理。', error })
      })
    } else {
      appendMessage(room.id, { kind: 'system', text: '已记录重试意见；这个房间现在没有连上，请继续或重新开始。' })
    }
    return ok({ room, message })
  }

  const rework = (room, body) => {
    const reviewBusy = room.live === true && typeof live.busyReview === 'function'
      ? live.busyReview(room.id) === true
      : false
    const decision = decideRework({ room, body, reviewBusy, at: Date.now() })
    if (decision.ok !== true) return fail(decision.code, decision.text)
    const { index, note } = decision
    const message = appendMessage(room.id, decision.message)
    appendHumanContext({ store, roomId: room.id, ...decision.context })
    const updated = applyRoundChange(store, room.id, current => {
      const target = current.stages?.[index]
      if (target === undefined || target.state !== STAGE_STATE.active) return null
      // 人的补充已经进入这次重跑；旧的“交给人”收口不能再拦住下一次输入。
      current.lastPlannerDecision = null
      // 重做会重新合并：上一次没解开的冲突和自动修复次数都从头算。
      current.mergeConflict = null
      if (current.stageRepairs !== undefined) delete current.stageRepairs[index]
      return { events: [{ type: 'stage.rework', payload: { stage: index, note } }] }
    })
    if (updated === null) return fail('conflict', '这一步的状态变了，再试一次')
    const reworked = activeDispatchAssignments(store, room.id, index)
    for (const assignment of reworked) {
      closeAssignment(store, assignment.id, 'failed')
    }
    closeStageObligations(room.id, updated.workRound?.id ?? room.workRound?.id, index, 'obligation.failed')
    emit('room', updated)
    expireCards(room.id, '这一步已经重做了')
    if (room.live === true && typeof live.reworkStage === 'function') {
      const roundId = updated.workRound?.id ?? room.workRound?.id ?? null
      // 人点重做时基座可能还在跑别的回合：先把这一拍落成效果，当场送不出去就留队，
      // 来源写清是人，执行官和规划师都不会把这句当成验收员的退回理由。
      void queueStudioEffect({
        store,
        live,
        roomId: room.id,
        roundId,
        actor: 'you',
        kind: 'studio.dispatch',
        payload: dispatchCommandOf({
          stageIndex: index,
          rework: true,
          note,
          source: COMMAND_SOURCE.YOU,
          ...(message?.id === undefined ? {} : { beat: { message: message.id } }),
        }),
        dedupeKey: `studio.dispatch:${roundId ?? ''}:${index}:rework:${message?.id ?? Date.now()}`,
        fallback: () => live.reworkStage(updated, index, note),
      }).then(queued => {
        if (queued.handled !== true && queued.queued !== true) {
          systemNotice({ store, roomId: room.id, text: '重做没能开始；待处理。' })
        }
      }).catch(error => {
        systemNotice({ store, roomId: room.id, text: '重做没能开始；待处理。', error })
      })
    } else {
      appendMessage(room.id, { kind: 'system', text: '已记录重做意见；这个房间现在没有连上，请继续或重新开始。' })
    }
    return ok({ room: updated, message })
  }

  // 退回指定步骤：目标步骤重新变成当前步骤，后面的步骤全部重来。
  // 人工关口的“补一句再跑”也走这里——目标是当前步骤时，效果就是带上下文重跑一次。
  const rewind = async (room, body, { allowBusy = false } = {}) => {
    const index = Number(body?.stage)
    const reviewBusy = room.live === true && typeof live.busyReview === 'function'
      ? live.busyReview(room.id) === true
      : false
    const decision = decideRewind({ room, body, allowBusy, reviewBusy, at: Date.now() })
    if (decision.ok !== true) return fail(decision.code, decision.text)
    const { note, wasDelivered } = decision
    // 已交付的房间被退回：先把这一轮重开（终态轮次只有这一条主动重开的路），
    // 完成时间和完成快照一起撤掉；交付记录照常留着，再按普通退回走同一套阶段转移。
    if (wasDelivered && typeof store.reopenWorkRound === 'function' && typeof room.workRound?.id === 'string') {
      const reopened = store.reopenWorkRound({ roomId: room.id, roundId: room.workRound.id })
      if (reopened === null) return fail('conflict', '这一轮状态变了，再试一次')
      room = reopened.room ?? store.readRoom?.(room.id) ?? room
    }
    const updated = applyRoundChange(store, room.id, current => {
      // 退回也是阶段转移：状态怎么走只有 stage-transitions.js 一处。
      const moved = rewindTo(current, index)
      if (moved === null) return null
      // 后面的阶段重新开始时从当时的 HEAD 取起点；目标步骤自己的起点要保留。
      for (const key of Object.keys(current.stageBases ?? {})) {
        if (Number(key) > index) delete current.stageBases[key]
      }
      for (const key of Object.keys(current.stageBaseManifests ?? {})) {
        if (Number(key) > index) delete current.stageBaseManifests[key]
      }
      current.mergeConflict = null
      current.blocked = null
      current.lastPlannerDecision = null
      current.openQuestion = null
      // 退回是新的会话边界：后面几步要重来，成员不能沿用旧一轮的记忆。
      current.sessionEpoch = Number(current.sessionEpoch ?? 0) + 1
      return {
        events: [
          { type: 'stage.rewind', payload: { stage: index, note } },
          ...(wasDelivered ? [{ type: 'room.reopened', payload: { stage: index } }] : []),
        ],
      }
    })
    if (updated === null) return fail('conflict', '这一步的状态变了，再试一次')
    for (let at = index; at < updated.stages.length; at += 1) {
      for (const assignment of activeDispatchAssignments(store, room.id, at)) {
        closeAssignment(store, assignment.id, at === index ? 'failed' : 'cancelled')
      }
    }
    closeStageObligations(room.id, updated.workRound?.id ?? room.workRound?.id, index, 'obligation.rewound')
    const reworkMessage = appendMessage(room.id, decision.message)
    appendHumanContext({ store, roomId: room.id, ...decision.context })
    for (const notice of decision.laterMessages) appendMessage(room.id, notice)
    emit('room', updated)
    expireCards(room.id, '这一步已经重做了')
    if (room.live === true) {
      const roundId = updated.workRound?.id ?? room.workRound?.id ?? null
      // 已交付的房间里退回：轮次重开了，但 live 可能已经 detach；先接回来再派。
      if (typeof live.isAttached === 'function' && live.isAttached(room.id) !== true && typeof live.attach === 'function') {
        try {
          await live.attach(updated, { resume: false })
        } catch (error) {
          systemNotice({ store, roomId: room.id, text: '退回时没能接回房间；待处理。', error })
        }
      }
      try {
        const queued = await queueStudioEffect({
          store,
          live,
          roomId: room.id,
          roundId,
          kind: 'studio.dispatch',
          payload: dispatchCommandOf({
            stageIndex: index,
            rework: true,
            note,
            source: COMMAND_SOURCE.YOU,
            ...(reworkMessage?.id === undefined ? {} : { beat: { message: reworkMessage.id } }),
          }),
          actor: 'you',
          dedupeKey: `studio.dispatch:${roundId}:${index}:rewind:${reworkMessage?.id ?? Date.now()}`,
          fallback: () => live.reworkStage?.(updated, index, note),
        })
        if (queued.handled !== true && queued.queued !== true) {
          appendMessage(room.id, { kind: 'system', text: '退回已记录；这一步还没开始，稍后再试。' })
        }
      } catch (error) {
        systemNotice({ store, roomId: room.id, text: '退回没能开始；待处理。', error })
      }
    } else {
      appendMessage(room.id, { kind: 'system', text: '已记录退回意见；这个房间现在没有连上，请继续或重新开始。' })
    }
    return ok({ room: updated })
  }

  return { accept, rework, retry, rewind }
}
