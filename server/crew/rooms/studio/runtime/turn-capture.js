import { markBlocked } from './blocked-write.js'
import { createHash } from 'node:crypto'
import { addTurnUsage } from '../../../../../shared/usage.js'
import { memberDisplayName } from '../../../members/labels.js'
import { createTurnDiagnostics } from './diagnostics.js'
import { verdictPassed } from '../../../../../shared/judgment.js'
import { receiptIssueOf } from '../../../../../shared/turn-receipt.js'
import { reworkFloor } from '../../../../../shared/attempt.js'
import { BLOCKED_REASON, OPEN_ROUND_STATUSES, PAUSE_REASON, ROOM_STATE, STAGE_STATE } from '../../../../../shared/states.js'
import { assignmentPhaseOf, isClosedAssignment, isOpenAssignment } from '../../../assignments.js'
import { askDecisionOf, askQuestionOf, claimIdOf, resumeRequestOf, rewindRequestOf, stopRequestOf, submitPlanOf, workSubmissionOf } from '../../../../../shared/gate.js'
import {
  activeDispatchAssignments as activeDispatch,
  assignmentForTurn,
  updateAssignment,
} from '../../../assignments.js'
import { dispatchOf } from '../../../assignment-projections.js'
import { captureWorkerResult } from './worker-result.js'
import { consumeSupplement, supplementRequestOf } from './review/supplement.js'
import { leadMemberOf, memberOf } from '../../../room-members.js'
import { deliverableStageIndex, isWorkStage } from './turn-utils.js'
import { limitCopyOf } from '../../../../../shared/limit-copy.js'
import { memberIdOfRef } from '../../../room-members.js'
import { vcsOf, workspaceOf } from './workspace.js'
import { handlePlannerTurn } from './planner-turn.js'
import { systemNotice } from '../../../notices.js'
import { INTERNAL_PROMPT_MARKER } from '../../../internal-prompts.js'
import { hasLaterWorkStage } from '../acceptance/review-policy.js'
import { redactSecrets } from '../../../../../shared/secrets.js'
import { beginWriteGuard, guardTurn, unreturnedReadOnlyViolations } from '../../../workspace/guard.js'
import { foreignReadsOf } from '../acceptance/read-boundary.js'
import { enforceWriteBoundary } from './result.js'
import { reduceTurnFate } from '../plan/turn-capture-reducer.js'
import { applyTurnFateEffects } from './turn-capture-effects.js'
import { applyRoundEvents } from '../../../rounds/command.js'
import { turnAccountOf } from '../../../accounting.js'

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
    const claimOnce = key => typeof store.claimFrame === 'function' ? store.claimFrame(roomId, key) !== false : true
    const capturedKey = `turn:captured:${turnId}`
    // 完成标记在效果都落定后才写；只有 attempt 没有 captured，说明上一进程死在半路。
    if (store.hasFrameClaim?.(roomId, capturedKey) === true) {
      state.capturedTurns.add(turnId)
      return
    }
    // 处理凭证落库：重启后重放、两条连接同时送到，都只有一次能通过。
    // 以前靠“从已落库的消息里猜哪些回合处理过”，猜的依据是一串消息类型，新类型的回合就漏。
    if (store.claimFrame?.(roomId, `turn:${turnId}`) === false) {
      // 半途而废的事实只报一次；不在这里重跑，避免半套效果被完整重放成两套。
      if (store.claimFrame?.(roomId, `turn:capture_incomplete:${turnId}`) !== false) {
        store.appendEvent?.(roomId, 'turn.capture_incomplete', { turnId })
        systemNotice({ store, roomId, text: '上一回合的处理没有做完；待处理。', show: true })
      }
      return { incomplete: true }
    }
    const room = store.readRoom(roomId)
    const memberId = memberIdOfRef(room, authorRef)
    const role = memberOf(room, memberId)?.role
    const calls = state.turns.get(turnId) ?? []
    const roundOpen = OPEN_ROUND_STATUSES.has(room?.workRound?.status ?? 'active')
    // 停下的一轮里，规划师的 resume_round 是唯一还要处理的回合：它是“继续”这条命令本身。
    const resumeTurn = role === 'lead' && resumeRequestOf(calls) !== null
    // 其它结束轮次的回合只可能是基座重放出来的旧回合（重启后同步历史、迟到的终态）。
    // 它不能再改房间，否则整台服务会在 attach 时因为“终态轮不能写”直接退出。
    if (!roundOpen && !resumeTurn) {
      state.capturedTurns.add(turnId)
      store.appendEvent?.(roomId, 'turn.after_round_closed', { turnId })
      return
    }
    // 已结束的轮次不能再记用量；否则晚到的回合会先撞上“终态轮不能写”，连忽略都做不到。
    // 停下轮次里的 resume 回合例外地会继续，但它的用量也不能写进已经停下的快照。
    if (!resumeTurn && turn?.usage !== undefined && turn?.usage !== null && claimOnce(`turn:usage:${turnId}`)) {
      {
        const current = store.readRoom(roomId)
        const usage = addTurnUsage(current?.usage, turn.usage)
        if (usage !== null) {
          applyRoundEvents({ store, roomId, events: [{ type: 'usage.recorded', payload: { usage } }] })
        }
      }
    }
    // 每回合的账：谁、哪个引擎和模型、多少 token、费用报没报。没有用量也记，
    // 引擎和模型是回合事实；费用未知就写 unknown，不拿 0 冒充免费。
    if (!resumeTurn && claimOnce(`turn:accounted:${turnId}`)) {
      const accountRoom = store.readRoom(roomId) ?? room
      store.appendEvent?.(roomId, 'turn.accounted', {
        turnId,
        memberId,
        role,
        ...turnAccountOf({ turn, member: memberId === null ? null : memberOf(accountRoom, memberId) }),
      })
    }
    // 回执与角色对账：基座说它实际拿到了什么，业务对照自己要求了什么；对不上记一条事实。
    if (room !== null && memberId !== null && turn?.receipt !== undefined
      && !state.receiptChecked.has(turnId) && claimOnce(`turn:receipt:${turnId}`)) {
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
    if (memberId !== null && claimOnce(`turn:guard:${turnId}`)) {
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
        const updated = markBlocked({
          store,
          roomId,
          emit,
          stage: stageIndex,
          reason: 'boundary',
          source: 'guard',
          members: stuck.map(item => item.memberId),
        })
      }
      // 读别人的工作副本也当场拦：不等验收判定，留下证据并停住这一轮。
      const foreign = foreignReadsOf({ calls, room, memberId, membersOnly: true })
      if (foreign.length > 0) {
        const active = (room.stages ?? []).findIndex(stage => stage.state === STAGE_STATE.active)
        const stageIndex = active < 0 ? 0 : active
        store.appendMessage(roomId, {
          kind: 'system',
          text: `${memberDisplayName(room, memberId)} 读了别人的工作副本：${foreign.slice(0, 3).map(item => `${item.path}（${item.root}）`).join('、')}；这一回合不算数，继续用其余人的结果。`,
        })
        const updated = markBlocked({
          store,
          roomId,
          emit,
          stage: stageIndex,
          reason: 'read-boundary',
          source: 'read-guard',
          members: [memberId],
          preserve: ['read-boundary'],
        })
      }
    }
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
    if (Number.isFinite(turn?.durationMs) && turn.durationMs >= 0 && memberId !== null && room !== null
      && claimOnce(`turn:stageTime:${turnId}`)) {
      const roleKind = memberOf(room, memberId)?.roleKind ?? role ?? 'member'
      const at = Number.isFinite(turn?.at) ? turn.at : Date.now()
      // 记时间只是复盘用的事实；轮次已经收了（迟到的回合）就记不上，也不该因此弄坏这一拍。
      try {
        const current = store.readRoom(roomId)
        const times = Array.isArray(current?.stageTimes) ? current.stageTimes : []
        applyRoundEvents({
          store,
          roomId,
          events: [{
            type: 'stage.updated',
            payload: { fields: { stageTimes: [...times, { stage: stageIndex, memberId, roleKind, ms: turn.durationMs, at }].slice(-60) } },
          }],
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
    const stopReason = typeof turn.stopReason === 'string' ? turn.stopReason : ''
    const pausedRoom = store.readRoom(roomId)
    const member = memberOf(room, memberId)
    // 回合正常结束，但租约要求的闭环工具没交（只回了文字）：这不算完成，按“没交回”提醒。
    const closure = turn.receipt?.closure
    const closureMissing = stopReason === 'completed' &&
      assignment !== null &&
      isOpenAssignment(assignment) &&
      closure?.required === true &&
      closure?.submitted !== true
    // “提醒过”只在真的停了、或有交接没闭环时才读消息；正常回合不为这条规则多读一遍。
    // 闭环缺失和 incomplete 走同一套提醒规则，否则每一回合都会重新提醒、永远不升级。
    const nudgedSinceSubmit = (assignment !== null &&
      ((stopReason !== '' && stopReason !== 'completed') || closureMissing === true)) &&
      store.readMessages(roomId).some(message => (
        message.meta?.kind === 'turn_incomplete' &&
        message.meta?.assignmentId === assignment.id &&
        Number(message.ts ?? 0) >= Number(assignment.submittedAt ?? assignment.sentAt ?? 0)
      ))
    // 平台为未覆盖的契约要求要过一次补交：这一次完成的回合同样要收，不能按旧回合丢掉。
    const supplementRequested = supplementRequestOf({ room, stageIndex, memberId, startedAt })
    const fate = reduceTurnFate({
      room,
      role,
      roleKind: member?.roleKind ?? role,
      memberId,
      startedAt,
      stageActivatedAt,
      assignment,
      stopReason,
      closureMissing,
      pausedByUser: pausedRoom?.state === ROOM_STATE.paused && pausedRoom?.pauseReason === PAUSE_REASON.user,
      nudgedSinceSubmit,
      supplementRequested,
      sendAvailable: typeof sendToMember === 'function',
      toolCalls: turn.toolCalls ?? 0,
      reply: turn.reply ?? '',
      pendingForMember,
    })
    // 命运的效果按固定顺序执行；规则只给 outcome，效果执行器不判断规则。
    const stopEventPayload = stop => ({
      turnId,
      memberId,
      stage: stageIndex,
      stopReason,
      ...(turn.stopDetail === undefined ? {} : { detail: turn.stopDetail }),
      ...(turn.limit === undefined ? {} : { limit: turn.limit }),
    })
    const fateEffects = () => {
      if (fate.outcome === 'stale') {
        const stale = fate.stale
        const extra = stale.reason === 'stage-started'
          ? { startedAt, activatedAt: stageActivatedAt, reason: 'stage-started' }
          : { startedAt, sentAt: assignment.sentAt }
        return [
          { kind: 'markCaptured' },
          { kind: 'diagnose', outcome: 'stale', extra },
          { kind: 'event', type: 'turn.stale', payload: { turnId, memberId, stage: stageIndex, ...extra } },
          { kind: 'message', message: { kind: 'system', text: stale.noticeText } },
        ]
      }
      if (fate.outcome === 'paused') {
        return [
          { kind: 'markCaptured', dropCalls: true },
          { kind: 'diagnose', outcome: 'paused', extra: { stopReason } },
          { kind: 'event', type: 'turn.paused', payload: { turnId, memberId, stage: stageIndex } },
          { kind: 'emitRoom', room: pausedRoom },
        ]
      }
      if (fate.outcome === 'nudge') {
        const stop = fate.stop
        return [
          { kind: 'markCaptured', dropCalls: true },
          { kind: 'diagnose', outcome: 'stopped', extra: { stopReason } },
          { kind: 'event', type: 'turn.stopped', payload: stopEventPayload(stop) },
          {
            kind: 'message',
            message: {
              kind: 'system',
              text: stop.noticeText,
              meta: { kind: 'turn_incomplete', turnId, assignmentId: assignment.id },
            },
          },
          { kind: 'deliver', text: stop.nudge.join('\n'), label: '补交提醒' },
          { kind: 'emitRoom' },
        ]
      }
      if (fate.outcome === 'stopped') {
        const stop = fate.stop
        // 停因要能读：保险丝、墙上上限说清是哪种；只有真的被外部停下才说“被停下”。
        const stopCause = turn.limit !== undefined && turn.limit !== null
          ? `；${limitCopyOf(turn.limit)}`
          : turn.stopDetail?.kind === 'wall'
            ? `；超过时间上限 ${Math.max(1, Math.round(Number(turn.stopDetail.maxMs ?? 0) / 60_000))} 分钟`
            : ''
        const effects = [
          { kind: 'markCaptured', dropCalls: true },
          { kind: 'diagnose', outcome: 'stopped', extra: { stopReason } },
          { kind: 'event', type: 'turn.stopped', payload: stopEventPayload(stop) },
        ]
        if (stop.closeOpenAssignment) {
          effects.push({ kind: 'closeAssignment', reason: 'failed' })
          effects.push({ kind: 'settle', noticeText: '这一步没有交回结果；待处理。' })
        }
        effects.push({ kind: 'closeOtherAssignments' })
        effects.push({
          kind: 'message',
          message: {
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
          },
        })
        effects.push({
          kind: 'reviewFail',
          reason: `${memberDisplayName(room, memberId)} 这一回合没有跑完（${stop.stopLabel}）`,
        })
        effects.push({ kind: 'emitRoom' })
        effects.push({ kind: 'recordProgress', progressed: false })
        return effects
      }
      if (fate.outcome === 'empty-dropped') {
        return [
          { kind: 'diagnose', outcome: 'empty' },
          { kind: 'markCaptured' },
          { kind: 'closeAssignment', reason: 'failed' },
          {
            kind: 'message',
            message: {
              kind: 'system',
              text: `${memberDisplayName(room, memberId)} 这一回合没有产出；继续等其它成员。`,
            },
          },
          { kind: 'settle', noticeText: '这一步没有产出；待处理。' },
        ]
      }
      if (fate.outcome === 'empty') return [{ kind: 'diagnose', outcome: 'empty' }]
      return []
    }
    applyTurnFateEffects({
      store,
      roomId,
      emit,
      integrator,
      review,
      state,
      sendToMember,
      assignment,
      memberId,
      turnId,
      stageIndex,
      writeTurn,
    }, fateEffects())
    if (fate.outcome !== 'captured') return
    state.capturedTurns.add(turnId)
    state.turns.delete(turnId)
    // 补交机会只给一次：这一回合收下后，旧交接不会再因为同一个标记被当新结果。
    if (supplementRequested) {
      consumeSupplement({ store, roomId, stageIndex })
      if (workSubmissionOf(calls) === null) {
        const blocked = markBlocked({
          store,
          roomId,
          emit,
          stage: stageIndex,
          reason: BLOCKED_REASON['proof-supplement'],
          memberId,
        })
        store.appendMessage(roomId, {
          kind: 'system',
          text: '补交回合没有交回；这一步的检查还不全。',
          meta: { kind: 'proof_supplement_missing', stage: stageIndex, memberId },
        })
      }
    }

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
    let completed = false
    try {
      const result = await captureTurnBody(turn, authorRef)
      // 半途而废的回合不写完成标记；下一次重放还能看见它没做完。
      completed = result?.incomplete !== true
      return result
    } finally {
      const turnId = turn?.turnId
      if (completed && typeof turnId === 'string' && turnId !== '') {
        store.claimFrame?.(roomId, `turn:captured:${turnId}`)
      }
      const current = store.readRoom(roomId)
      if (current !== null) beginWriteGuard(current)
    }
  }

  return captureTurn
}
