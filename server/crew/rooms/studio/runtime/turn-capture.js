import { createHash } from 'node:crypto'
import { addTurnUsage } from '../../../../../shared/usage.js'
import { memberDisplayName } from '../../../members/labels.js'
import { createTurnDiagnostics } from './diagnostics.js'
import { verdictPassed } from '../../../../../shared/judgment.js'
import { closureToolsOf, receiptIssueOf } from '../../../../../shared/turn-receipt.js'
import { reworkFloor } from '../../../../../shared/attempt.js'
import { OPEN_ROUND_STATUSES, PAUSE_REASON, ROOM_STATE, STAGE_STATE } from '../../../../../shared/states.js'
import { assignmentPhaseOf, closeAssignment, isClosedAssignment, isOpenAssignment, isSubmittedAssignment } from '../../../assignments.js'
import { askDecisionOf, askQuestionOf, claimIdOf, resumeRequestOf, rewindRequestOf, stopRequestOf, submitPlanOf, workSubmissionOf } from '../../../../../shared/gate.js'
import {
  activeDispatchAssignments as activeDispatch,
  assignmentForTurn,
  updateAssignment,
} from '../../../assignments.js'
import { dispatchOf } from '../../../assignment-projections.js'
import { captureWorkerResult } from './worker-result.js'
import { leadMemberOf, memberOf } from '../../../room-members.js'
import { deliverableStageIndex, isWorkStage } from './turn-utils.js'
import { limitCopyOf } from '../../../../../shared/limit-copy.js'
import { memberIdOfRef } from '../../../room-members.js'
import { vcsOf, workspaceOf } from './workspace.js'
import { systemNotice } from '../../../notices.js'
import { deliverSystem } from '../../../system-delivery.js'
import { handlePlannerTurn } from './planner-turn.js'
import { INTERNAL_PROMPT_MARKER } from '../../../internal-prompts.js'
import { hasLaterWorkStage } from '../acceptance/review-policy.js'
import { redactSecrets } from '../../../../../shared/secrets.js'
import { beginWriteGuard, guardTurn, unreturnedReadOnlyViolations } from '../../../workspace/guard.js'
import { foreignReadsOf } from '../acceptance/read-boundary.js'
import { enforceWriteBoundary } from './result.js'
import { decideEmptyTurn, decideStaleTurn, decideStoppedTurn } from '../plan/turn-capture-decision.js'
import { applyRoundChange } from '../../../rounds/command.js'

export const createTurnCapture = ({
  store,
  roomId,
  emit,
  files,
  state,
  integrator,
  review,
  routePlannerDecision,
  markResultReady,
  confirmStage = null,
  rewindStage = null,
  adviseStop = null,
  resumeRound = null,
  applyPlan = null,
  writeDiagnostic = null,
  setMembers = null,
  sendToMember = null,
  planNudges = null,
  amendAcceptance = null,
}) => {
  const captureTurnBody = async (turn, authorRef) => {
    const turnId = turn?.turnId
    if (typeof turnId !== 'string' || state.capturedTurns.has(turnId)) return
    // 处理凭证落库：重启后重放、两条连接同时送到，都只有一次能通过。
    // 以前靠“从已落库的消息里猜哪些回合处理过”，猜的依据是一串消息类型，新类型的回合就漏。
    if (store.claimFrame?.(roomId, `turn:${turnId}`) === false) {
      state.capturedTurns.add(turnId)
      return
    }
    const room = store.readRoom(roomId)
    const roundOpen = OPEN_ROUND_STATUSES.has(room?.workRound?.status ?? 'active')
    // 轮次已经结束：这条回合只可能是基座重放出来的旧回合（重启后同步历史、迟到的终态）。
    // 它不能再改房间，否则整台服务会在 attach 时因为“终态轮不能写”直接退出。
    if (!roundOpen) {
      state.capturedTurns.add(turnId)
      store.appendEvent?.(roomId, 'turn.after_round_closed', { turnId })
      return
    }
    // 已结束的轮次不能再记用量；否则晚到的回合会先撞上“终态轮不能写”，连忽略都做不到。
    if (turn?.usage !== undefined && turn?.usage !== null) {
      applyRoundChange(store, roomId, current => {
        const usage = addTurnUsage(current.usage, turn.usage)
        if (usage === null) return null
        current.usage = usage
        return { events: [] }
      })
    }
    const memberId = memberIdOfRef(room, authorRef)
    // 回执与角色对账：基座说它实际拿到了什么，业务对照自己要求了什么；对不上记一条事实。
    if (room !== null && memberId !== null && turn?.receipt !== undefined && !state.receiptChecked.has(turnId)) {
      state.receiptChecked.add(turnId)
      const member = memberOf(room, memberId)
      const issue = receiptIssueOf({ receipt: turn?.receipt, roleKind: member?.roleKind ?? member?.role })
      if (issue !== null) {
        store.appendMessage(roomId, {
          kind: 'system',
          text: `${memberDisplayName(room, memberId)} 这一回合的回执和租约对不上：${issue}；已记录，继续。`,
          meta: { kind: 'receipt_mismatch', turnId },
        })
        store.appendEvent?.(roomId, 'turn.receipt_mismatch', { turnId, issue })
      }
    }
    // 成员的 shell 不做 OS 沙箱；这里在回合后对账，越界写到别人工作树的改动退回。
    if (memberId !== null) {
      // 并行派发时别人的副本本来就在变：跨人对账会把队友的工作算成越界，只看说话人自己的树。
      const guardStage = room === null ? -1 : deliverableStageIndex(room)
      const guardingParallel = guardStage >= 0 && (dispatchOf(store, roomId, guardStage)?.workers?.length ?? 0) > 1
      const violations = guardTurn(room, memberId, { others: !guardingParallel })
      for (const violation of violations) {
        store.appendMessage(roomId, {
          kind: 'system',
          text: `${memberDisplayName(room, memberId)} 改到了 ${memberDisplayName(room, violation.memberId)} 的工作副本；${violation.reverted ? '越界改动已经退回' : '没有自动退回，请人看一下'}。`,
        })
      }
      // 只读角色改了别人正在用的工作树、又退不回去：继续做只会把两份改动搅在一起。
      const stuck = unreturnedReadOnlyViolations({ room, memberId, violations })
      if (stuck.length > 0) {
        const active = (room.stages ?? []).findIndex(stage => stage.state === STAGE_STATE.active)
        const stageIndex = active < 0 ? 0 : active
        store.appendMessage(roomId, {
          kind: 'system',
          text: '这一轮先停下：越界改动没能退回，等人处理。',
        })
        const updated = applyRoundChange(store, roomId, current => {
          current.blocked = {
            stage: stageIndex,
            reason: 'boundary',
            source: 'guard',
            members: stuck.map(item => item.memberId),
            at: Date.now(),
          }
          return { events: [{ type: 'stage.blocked', payload: { stage: stageIndex, reason: 'boundary', source: 'guard' } }] }
        })
        if (updated !== null) emit?.('room', updated)
      }
      // 读别人的工作副本也当场拦：不等验收判定，留下证据并停住这一轮。
      const calls = state.turns.get(turnId) ?? []
      const foreign = foreignReadsOf({ calls, room, memberId, membersOnly: true })
      if (foreign.length > 0) {
        const active = (room.stages ?? []).findIndex(stage => stage.state === STAGE_STATE.active)
        const stageIndex = active < 0 ? 0 : active
        store.appendMessage(roomId, {
          kind: 'system',
          text: `${memberDisplayName(room, memberId)} 读了别人的工作副本：${foreign.slice(0, 3).map(item => `${item.path}（${item.root}）`).join('、')}；这一回合不算数，继续用其余人的结果。`,
        })
        const updated = applyRoundChange(store, roomId, current => {
          if (current.blocked?.reason === 'read-boundary') return null
          current.blocked = {
            stage: stageIndex,
            reason: 'read-boundary',
            source: 'read-guard',
            members: [memberId],
            at: Date.now(),
          }
          return { events: [{ type: 'stage.blocked', payload: { stage: stageIndex, reason: 'read-boundary', source: 'read-guard' } }] }
        })
        if (updated !== null) emit?.('room', updated)
      }
    }
    const role = memberOf(room, memberId)?.role
    const calls = state.turns.get(turnId) ?? []
    const leadTurn = role === 'lead' && memberId !== null && memberId === leadMemberOf(room)?.id
    // 规划师这一侧的房间动作都在 planner-turn.js：处理掉就结束这个回合。
    if (role === 'lead' || leadTurn) {
      const handled = await handlePlannerTurn({
        store, roomId, emit, state, room, memberId, turn, turnId, calls, role, leadTurn,
        leadId: leadMemberOf(room)?.id ?? null,
        sendToMember, planNudges, resumeRound, adviseStop, rewindStage, applyPlan,
        setMembers, confirmStage, roundOpen, amendAcceptance,
      })
      // 处理掉的分支返回 undefined，没处理才返回 false；只认这一个出口。
      if (handled !== false) return
    }
    const stageIndex = room === null ? 0 : deliverableStageIndex(room)
    const dispatch = room === null ? null : dispatchOf(store, roomId, stageIndex)
    // 旧尝试的回合可能在新一次派发之后才回来；开始时间早于当前交接就丢弃，别污染新结果。
    const startedAt = Number.isFinite(turn?.at) && Number.isFinite(turn?.durationMs)
      ? turn.at - turn.durationMs
      : null
    // 归属认这一回合自己写下的 claim id：先看认领，再看交回；迟到回合也不会串到新一拍。
    const claimId = claimIdOf(calls) || workSubmissionOf(calls)?.claimId || ''
    const assignment = memberId === null || room === null
      ? null
      : assignmentForTurn(store, roomId, stageIndex, memberId, claimId)
    // 归因失败和迟到回合都只留诊断，不改变实际归属。
    if (role === 'worker' && assignment === null) {
      store.appendEvent(roomId, 'turn.unattributed', {
        turnId,
        memberId,
        stage: stageIndex,
        startedAt,
      })
    }
    if (assignment !== null && isClosedAssignment(assignment)) {
      store.appendEvent(roomId, 'turn.late_terminal', {
        turnId,
        memberId,
        stage: stageIndex,
        assignmentId: assignment.id,
        phase: assignmentPhaseOf(assignment),
      })
    }
    const parallel = (dispatch?.workers?.length ?? 0) > 1
    const writeTurnDiagnostic = createTurnDiagnostics({ store, roomId, writeDiagnostic })
    const writeTurn = (outcome, extra = {}) => writeTurnDiagnostic({ room, stageIndex, memberId, role, turn, outcome, extra })
    writeTurn('captured')
    // 这一步的时间只记事实：谁、花了多久、哪一步；收盘时据此说清慢在哪。
    if (Number.isFinite(turn?.durationMs) && turn.durationMs >= 0 && memberId !== null && room !== null) {
      const roleKind = memberOf(room, memberId)?.roleKind ?? role ?? 'member'
      const at = Number.isFinite(turn?.at) ? turn.at : Date.now()
      // 记时间只是复盘用的事实；轮次已经收了（迟到的回合）就记不上，也不该因此弄坏这一拍。
      try {
        applyRoundChange(store, roomId, current => {
          const times = Array.isArray(current.stageTimes) ? current.stageTimes : []
          current.stageTimes = [...times, { stage: stageIndex, memberId, roleKind, ms: turn.durationMs, at }].slice(-60)
          return {}
        })
      } catch {}
    }
    const pendingForMember = role === 'worker' &&
      assignment !== null &&
      isOpenAssignment(assignment) &&
      assignment.context?.parallel === true
    const stageActivatedAt = Number.isFinite(room?.stages?.[stageIndex]?.activatedAt)
      ? room.stages[stageIndex].activatedAt
      : null
    const stale = decideStaleTurn({
      room,
      role,
      memberId,
      startedAt,
      stageActivatedAt,
      assignmentSentAt: assignment !== null && Number.isFinite(assignment.sentAt) ? assignment.sentAt : null,
    })
    if (stale.stale) {
      state.capturedTurns.add(turnId)
      if (stale.reason === 'stage-started') {
        writeTurn('stale', { startedAt, activatedAt: stageActivatedAt, reason: 'stage-started' })
        store.appendEvent(roomId, 'turn.stale', {
          turnId,
          memberId,
          stage: stageIndex,
          startedAt,
          activatedAt: stageActivatedAt,
          reason: 'stage-started',
        })
      } else {
        writeTurn('stale', { startedAt, sentAt: assignment.sentAt })
        store.appendEvent(roomId, 'turn.stale', {
          turnId,
          memberId,
          stage: stageIndex,
          startedAt,
          sentAt: assignment.sentAt,
        })
      }
      store.appendMessage(roomId, { kind: 'system', text: stale.noticeText })
      return
    }

    // 被停下或失败的回合不是交付结果：文末那句“已停下”不能当成结果送去复核。
    // 终态来自基座的 digest（唯一真相），房间只按它分路。
    const stopReason = typeof turn.stopReason === 'string' ? turn.stopReason : ''
    if (stopReason !== '' && stopReason !== 'completed') {
      state.capturedTurns.add(turnId)
      state.turns.delete(turnId)
      // 人按了暂停：这不是失败，也不是“没交回”。交接留在原地，继续时按断点续上；
      // 标成 failed 会让 resume 以为这一步已经死了，房间就再也接不回来。
      const pausedRoom = store.readRoom(roomId)
      const member = memberOf(room, memberId)
      const stop = decideStoppedTurn({
        room,
        stopReason,
        memberId,
        // 提醒要照着这个角色的收口工具说：规划师交的是决定，不是工作结果。
        closureTool: closureToolsOf(member?.roleKind ?? role)[0] ?? 'submit_work',
        pausedByUser: pausedRoom?.state === ROOM_STATE.paused && pausedRoom?.pauseReason === PAUSE_REASON.user,
        hasAssignment: assignment !== null,
        assignmentClosed: assignment !== null && isClosedAssignment(assignment),
        assignmentOpen: assignment !== null && isOpenAssignment(assignment),
        assignmentSubmitted: assignment !== null && isSubmittedAssignment(assignment),
        assignmentReason: assignment?.reason ?? '',
        // “提醒过”读房间里已有的那条消息，不在交接上多记一个时间。
        nudgedSinceSubmit: assignment !== null && store.readMessages(roomId).some(message => (
          message.meta?.kind === 'turn_incomplete' &&
          message.meta?.assignmentId === assignment.id &&
          Number(message.ts ?? 0) >= Number(assignment.submittedAt ?? assignment.sentAt ?? 0)
        )),
        sendAvailable: typeof sendToMember === 'function',
      })
      if (stop.action === 'paused') {
        writeTurn('paused', { stopReason })
        store.appendEvent(roomId, 'turn.paused', { turnId, memberId, stage: stageIndex })
        // 暂停是房间的事实；交接保持 open，没有额外的 flag 要写。
        emit?.('room', pausedRoom)
        return
      }
      writeTurn('stopped', { stopReason })
      store.appendEvent(roomId, 'turn.stopped', {
        turnId,
        memberId,
        stage: stageIndex,
        stopReason,
        ...(turn.stopDetail === undefined ? {} : { detail: turn.stopDetail }),
        ...(turn.limit === undefined ? {} : { limit: turn.limit }),
      })
      // 没交回是一次可以马上纠正的事实：先提醒一次交点东西，不立刻判死。
      // 只提醒一次；还是不交，才按“没有交回”处理，房间亮出退回重做的卡。
      if (stop.action === 'nudge') {
        store.appendMessage(roomId, {
          kind: 'system',
          text: stop.noticeText,
          meta: { kind: 'turn_incomplete', turnId, assignmentId: assignment.id },
        })
        void deliverSystem({
          store,
          roomId,
          memberId,
          text: stop.nudge.join('\n'),
          label: '补交提醒',
          send: (memberId, text, options) => sendToMember(memberId, text, options),
        }).catch(error => {
          systemNotice({ store, roomId, text: '补交提醒没有送到；待处理。', error })
        })
        emit?.('room', store.readRoom(roomId))
        return
      }
      if (stop.closeOpenAssignment) {
        closeAssignment(store, assignment.id, 'failed')
        const done = integrator.settle(memberId, turnId, true)
        if (done !== null) {
          const remaining = done.workers.filter(worker => !done.failed.includes(worker))
          if (remaining.length === 0) {
            // 卡住是这一步的事实，落在消息上；交接行不再记时间。
            systemNotice({
              store,
              roomId,
              text: '这一步没有交回结果；待处理。',
              meta: { stall: { stage: done.stageIndex } },
            })
            emit?.('room', store.readRoom(roomId))
          } else {
            void integrator.enqueue(() => integrator.integrate({ ...done, workers: remaining, turnId }))
          }
        }
      }
      // 回合已经结束，这个人的交接不能继续挂着：界面会一直显示“正在安排”，
      // 房间也不会再有人推它。没收口的一律标成失败，交给后面的卡和审计说话。
      for (const item of activeDispatch(store, roomId, stageIndex)) {
        if (item.toMemberId !== memberId) continue
        if (!isOpenAssignment(item)) continue
        if (assignment !== null && item.id === assignment.id) continue
        closeAssignment(store, item.id, 'failed')
      }
      // 没交回不是“没跑完”：它跑完了，但没有任何结构性提交，平台不拿文字当结果。
      // 停因要能读：保险丝、墙上上限说清是哪种；只有真的被外部停下才说“被停下”。
      const stopCause = turn.limit !== undefined && turn.limit !== null
        ? `；${limitCopyOf(turn.limit)}`
        : turn.stopDetail?.kind === 'wall'
          ? `；超过时间上限 ${Math.max(1, Math.round(Number(turn.stopDetail.maxMs ?? 0) / 60_000))} 分钟`
          : ''
      store.appendMessage(roomId, {
        kind: 'system',
        text: `${memberDisplayName(room, memberId)} 这一回合没有跑完（${stop.stopLabel}${stopCause}）；这一步还没有交回。`,
        // 重启后基座会重放这一回合；带上 turnId，seed 认得它已经处理过。
        meta: {
          kind: 'turn_stopped',
          turnId,
          ...(stop.stalled ? { stall: { stage: stageIndex } } : {}),
          ...(turn.stopDetail === undefined ? {} : { detail: turn.stopDetail }),
          ...(turn.limit === undefined ? {} : { limit: turn.limit }),
        },
      })
      // 验收员没跑完：这一拍复核当场作废，不让房间空等下一次超时。
      // 只报“谁、怎么停的”；收据由复核轮次在收口时统一交一张。
      review.fail?.({
        memberId,
        reason: `${memberDisplayName(room, memberId)} 这一回合没有跑完（${stop.stopLabel}）`,
      })
      emit?.('room', store.readRoom(roomId))
      state.recordTurn(false)
      return
    }
    const empty = decideEmptyTurn({ toolCalls: turn.toolCalls ?? 0, reply: turn.reply ?? '', pendingForMember })
    if (empty.action !== 'capture') {
      writeTurn('empty')
      if (empty.action === 'drop-pending') {
        state.capturedTurns.add(turnId)
        if (assignment !== null) {
          closeAssignment(store, assignment.id, 'failed')
        }
        store.appendMessage(roomId, {
          kind: 'system',
          text: `${memberDisplayName(room, memberId)} 这一回合没有产出；继续等其它成员。`,
        })
        const done = integrator.settle(memberId, turnId, true)
        if (done !== null) {
          const remaining = done.workers.filter(worker => !done.failed.includes(worker))
          if (remaining.length === 0) {
            systemNotice({
              store,
              roomId,
              text: '这一步没有产出；待处理。',
              meta: { stall: { stage: done.stageIndex } },
            })
            emit?.('room', store.readRoom(roomId))
          } else {
            void integrator.enqueue(() => integrator.integrate({ ...done, workers: remaining, turnId }))
          }
        }
      }
      return
    }
    state.capturedTurns.add(turnId)
    state.turns.delete(turnId)

    if (await review.consume({ turn, memberId, turnId, room, calls })) {
      writeTurn('review')
      state.recordTurn(true)
      return
    }

    store.appendEvent(roomId, 'turn.completed', { turnId, memberId: memberId ?? 'unknown' })
    if (role === 'lead' && routePlannerDecision(room, stageIndex, turn, calls)) {
      writeTurn('decision')
      // 规划师交给人或安排返工，本身就是进展；不能算作空转。
      state.recordTurn(true)
      return
    }
    if (role !== 'worker') {
      writeTurn('ignored')
      state.recordTurn(false)
      return
    }

    await captureWorkerResult({
      store, roomId, emit, files, state, integrator, review, markResultReady,
      room, memberId, turn, turnId, calls, stageIndex, dispatch, parallel,
      assignment, pendingForMember, writeTurn,
    })
  }

  // 一回合的所有写入都落定之后再拍基线：包括平台自己的候选提交和证明落盘。
  // 拍早了，下一回合（比如规划师那几秒的决定）会把平台造成的改动算成越界。
  const captureTurn = async (turn, authorRef) => {
    try {
      return await captureTurnBody(turn, authorRef)
    } finally {
      const current = store.readRoom(roomId)
      if (current !== null) beginWriteGuard(current)
    }
  }

  return captureTurn
}
