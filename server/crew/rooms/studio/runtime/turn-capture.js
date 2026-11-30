import { createHash } from 'node:crypto'
import { addTurnUsage } from '../../../../../shared/usage.js'
import { memberDisplayName } from '../../../members/labels.js'
import { createTurnDiagnostics } from './diagnostics.js'
import { verdictPassed } from '../../../../../shared/judgment.js'
import { closureToolsOf, receiptIssueOf } from '../../../../../shared/turn-receipt.js'
import { reworkFloor } from '../../../../../shared/attempt.js'
import { ASSIGNMENT_TERMINAL, OPEN_ROUND_STATUSES, PAUSE_REASON, ROOM_STATE, STAGE_STATE } from '../../../../../shared/states.js'
import { askDecisionOf, askQuestionOf, resumeRequestOf, rewindRequestOf, stopRequestOf, submitPlanOf, modelAdjustmentOf } from '../../../../../shared/gate.js'
import {
  activeDispatchAssignments as activeDispatch,
  assignmentForTurn,
  transitionAssignment,
  updateAssignment,
} from '../../../assignments.js'
import { dispatchOf } from '../../../assignment-projections.js'
import { captureWorkerResult } from './worker-result.js'
import { leadMemberOf, memberOf } from '../../../room-members.js'
import { deliverableStageIndex, isWorkStage, memberForRef } from './turn-utils.js'
import { vcsOf, workspaceOf } from './workspace.js'
import { systemNotice } from '../../../notices.js'
import { handlePlannerTurn } from './planner-turn.js'
import { INTERNAL_PROMPT_MARKER } from '../../../internal-prompts.js'
import { hasLaterWorkStage } from '../acceptance/review-policy.js'
import { cancelAssignmentLease } from '../plan/assignment-lease.js'
import { redactSecrets } from '../../../../../shared/secrets.js'
import { beginWriteGuard, guardTurn, unreturnedReadOnlyViolations } from '../../../workspace/guard.js'
import { foreignReadsOf } from '../acceptance/read-boundary.js'
import { parkPackageProof } from '../delivery/proof-assembly.js'
import { enforceWriteBoundary } from './result.js'
import { ownsProofFileFor } from '../delivery/write-boundary.js'
import { packageProofFile } from '../../../../../shared/proof.js'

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
  adjustModel = null,
  writeDiagnostic = null,
  setMembers = null,
  sendToMember = null,
  planNudges = null,
  amendAcceptance = null,
  retryStage = null,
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
      store.updateRound(roomId, current => {
        const usage = addTurnUsage(current.usage, turn.usage)
        if (usage === null) return null
        current.usage = usage
        return { events: [] }
      })
    }
    const memberId = memberForRef(room, authorRef)
    // 写的模型和实际跑的模型对不上：房间点名的是一个，引擎自己报的是另一个。
    // 以前这条事实平台没有，房间写着 Claude、实际跑在 pi 上也没人知道（真房发生过）。
    // 引擎不报模型（pi、部分 CLI）就没有这条可比，不猜。
    if (room !== null && memberId !== null && typeof turn?.model === 'string' && turn.model !== '') {
      const declared = memberOf(room, memberId)?.body?.model
      if (typeof declared === 'string' && declared !== '' && declared !== turn.model) {
        const reported = (store.readMessages(roomId) ?? []).some(message => (
          message.meta?.kind === 'model_drift' &&
          message.meta?.memberId === memberId &&
          message.meta?.actual === turn.model
        ))
        if (!reported) {
          store.appendEvent?.(roomId, 'member.model_drift', {
            memberId,
            declared,
            actual: turn.model,
            turnId,
          })
          store.appendMessage(roomId, {
            kind: 'system',
            text: `${memberDisplayName(room, memberId)}这一回合实际用的是 ${turn.model}，不是房间里写的 ${declared}。`,
            meta: { kind: 'model_drift', memberId, declared, actual: turn.model },
          })
        }
      }
    }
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
        const updated = store.updateRound(roomId, current => {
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
        const updated = store.updateRound(roomId, current => {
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
        sendToMember, planNudges, resumeRound, adviseStop, rewindStage, applyPlan, adjustModel,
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
    const assignment = memberId === null || room === null
      ? null
      : assignmentForTurn(store, roomId, stageIndex, memberId, turnId, startedAt)
    // 归因失败和迟到回合都只留诊断，不改变实际归属。
    if (role === 'worker' && assignment === null) {
      store.appendEvent(roomId, 'turn.unattributed', {
        turnId,
        memberId,
        stage: stageIndex,
        startedAt,
      })
    }
    if (assignment !== null && ASSIGNMENT_TERMINAL.has(assignment.status)) {
      store.appendEvent(roomId, 'turn.late_terminal', {
        turnId,
        memberId,
        stage: stageIndex,
        assignmentId: assignment.id,
        status: assignment.status,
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
        store.updateRound(roomId, current => {
          const times = Array.isArray(current.stageTimes) ? current.stageTimes : []
          current.stageTimes = [...times, { stage: stageIndex, memberId, roleKind, ms: turn.durationMs, at }].slice(-60)
          return {}
        })
      } catch {}
    }
    const pendingForMember = role === 'worker' &&
      assignment !== null &&
      ['created', 'sent', 'working'].includes(assignment.status) &&
      assignment.context?.parallel === true
    const stageActivatedAt = Number.isFinite(room?.stages?.[stageIndex]?.activatedAt)
      ? room.stages[stageIndex].activatedAt
      : null
    if (
      role === 'worker' &&
      startedAt !== null &&
      stageActivatedAt !== null &&
      startedAt < stageActivatedAt - 5000
    ) {
      state.capturedTurns.add(turnId)
      writeTurn('stale', { startedAt, activatedAt: stageActivatedAt, reason: 'stage-started' })
      store.appendEvent(roomId, 'turn.stale', {
        turnId,
        memberId,
        stage: stageIndex,
        startedAt,
        activatedAt: stageActivatedAt,
        reason: 'stage-started',
      })
      store.appendMessage(roomId, {
        kind: 'system',
        text: `${memberDisplayName(room, memberId)} 的旧回合结果已忽略；这一步刚开始。`,
      })
      return
    }
    if (
      role === 'worker' &&
      assignment !== null &&
      startedAt !== null &&
      Number.isFinite(assignment.sentAt) &&
      startedAt < assignment.sentAt - 5000
    ) {
      state.capturedTurns.add(turnId)
      writeTurn('stale', { startedAt, sentAt: assignment.sentAt })
      store.appendEvent(roomId, 'turn.stale', {
        turnId,
        memberId,
        stage: stageIndex,
        startedAt,
        sentAt: assignment.sentAt,
      })
      store.appendMessage(roomId, {
        kind: 'system',
        text: `${memberDisplayName(room, memberId)} 的旧回合结果已忽略；这一步已经重开。`,
      })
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
      if (pausedRoom?.state === ROOM_STATE.paused && pausedRoom?.pauseReason === PAUSE_REASON.user) {
        writeTurn('paused', { stopReason })
        store.appendEvent(roomId, 'turn.paused', { turnId, memberId, stage: stageIndex })
        if (assignment !== null && ['created', 'sent', 'working'].includes(assignment.status)) {
          updateAssignment(store, assignment.id, { flags: { ...(assignment.flags ?? {}), paused: true } })
        }
        emit?.('room', pausedRoom)
        return
      }
      writeTurn('stopped', { stopReason })
      store.appendEvent(roomId, 'turn.stopped', { turnId, memberId, stage: stageIndex, stopReason })
      // 没交回是一次可以马上纠正的事实：先提醒一次交点东西，不立刻判死。
      // 只提醒一次；还是不交，才按“没有交回”处理，房间亮出退回重做的卡。
      if (
        stopReason === 'incomplete' &&
        assignment !== null &&
        ['created', 'sent', 'working'].includes(assignment.status) &&
        assignment.flags?.closureNudge !== true &&
        typeof sendToMember === 'function'
      ) {
        updateAssignment(store, assignment.id, {
          flags: { ...(assignment.flags ?? {}), closureNudge: true, closureNudgeAt: Date.now() },
        })
        // 提醒要照着这个角色的收口工具说：规划师交的是决定，不是工作结果。
        const member = memberOf(room, memberId)
        const closureTool = closureToolsOf(member?.roleKind ?? role)[0] ?? 'submit_work'
        const nudge = closureTool === 'submit_decision'
          ? [
            '这一回合没有交回结果。',
            '退回之后用 lodge_gate_submit_decision 交回：decision 写 rework 或 human，reason 一句话说清为什么。',
            '不用再跑命令，也不要只把决定写进回复。',
          ]
          : [
            '这一回合没有交回结果。',
            '做完后用 lodge_gate_submit_work 交回：summary 一句话写清交回了什么，files 列出这次改动的文件路径（相对仓库根）。',
            '交付物没齐就说明卡在哪，不要交空清单。',
          ]
        store.appendMessage(roomId, {
          kind: 'system',
          text: `${memberDisplayName(room, memberId)} 这一回合没有交回结果；已经提醒它用 lodge_gate_${closureTool} 交回。`,
          meta: { kind: 'turn_incomplete', turnId },
        })
        void Promise.resolve(sendToMember(memberId, nudge.join('\n'))).catch(() => {})
        emit?.('room', store.readRoom(roomId))
        return
      }
      if (assignment !== null && ['created', 'sent', 'working'].includes(assignment.status)) {
        transitionAssignment(store, assignment.id, 'failed', {
          resultText: stopReason === 'stopped' ? '回合被停下' : '回合没有跑完',
        })
        cancelAssignmentLease({ store, roomId, assignmentId: assignment.id })
        const done = integrator.settle(memberId, turnId, true)
        if (done !== null) {
          const remaining = done.workers.filter(worker => !done.failed.includes(worker))
          if (remaining.length === 0) {
            systemNotice({ store, roomId, text: '这一步没有交回结果；待处理。' })
            // 被停下也要给出去处：和“没有产出”一样把这一步标成卡住，
            // 房间才会亮出「退回重做」的卡，而不是留一句待处理让人干等。
            for (const item of activeDispatch(store, roomId, done.stageIndex)) {
              updateAssignment(store, item.id, { flags: { ...(item.flags ?? {}), stalled: true } })
            }
            emit?.('room', store.readRoom(roomId))
          } else {
            void integrator.enqueue(() => integrator.integrate({ ...done, workers: remaining, turnId }))
          }
        }
      }
      // 派活失败先由平台自己补一次：一次抖动不该变成一张要人点的卡。
      // 只补单人的派活；并行阶段交给整合器，不在这里各派一次。
      const stageAssignees = Array.isArray(room?.stages?.[stageIndex]?.assignees)
        ? room.stages[stageIndex].assignees
        : []
      const retryable = assignment !== null &&
        ['dispatch', 'rework', 'retry'].includes(assignment.reason) &&
        typeof retryStage === 'function' &&
        stageAssignees.length <= 1 &&
        room?.orchestration !== 'parallel' &&
        (room?.dispatchRetries?.[stageIndex] ?? 0) < 1
      if (retryable) {
        store.updateRound(roomId, current => {
          current.dispatchRetries = {
            ...(current.dispatchRetries ?? {}),
            [stageIndex]: (current.dispatchRetries?.[stageIndex] ?? 0) + 1,
          }
          return { events: [{ type: 'stage.retried', payload: { stage: stageIndex, memberId } }] }
        })
        store.appendMessage(roomId, {
          kind: 'system',
          text: `${memberDisplayName(room, memberId)} 这一回合没有跑完；平台再派一次。`,
          meta: { kind: 'turn_retried', turnId },
        })
        try {
          const before = new Set((store.readAssignments(roomId, { stage: stageIndex, limit: 500 }) ?? []).map(item => item.id))
          // 派出去再结束这一拍：房间看到的“在跑”和基座真的收到的是同一刻。
          await retryStage(store.readRoom(roomId), stageIndex, {
            only: [memberId],
            rework: assignment.reason === 'rework',
            // 每次重派都是一个新交接：补派次数是房间账本上的事实，同一拍重放仍然去重。
            beat: { attempt: Math.max(1, Number(store.readRoom(roomId)?.dispatchRetries?.[stageIndex] ?? 0) || 1) },
          })
          // 重派必须真的落地：这一拍之后必须有一份**新的**交接。原来的判据看“有没有活的交接”，
          // 被去重退回旧那份（状态还是 reported）时也算“有”，房间于是干等 20 分钟。
          const after = store.readAssignments(roomId, { stage: stageIndex, limit: 500 }) ?? []
          const fresh = after.some(item => !before.has(item.id) &&
            ['created', 'sent', 'working', 'reported'].includes(item.status))
          if (!fresh) {
            store.appendEvent(roomId, 'stage.retry_lost', { stage: stageIndex, memberId })
            store.appendMessage(roomId, {
              kind: 'system',
              text: '平台重派没有落地；这一步停住了，点“继续”我再派一次。',
              meta: { kind: 'stalled', stage: stageIndex },
            })
            emit?.('room', store.readRoom(roomId))
          }
        } catch (error) {
          systemNotice({ store, roomId, text: '平台重派也没成功；这一步等你处理。', error })
        }
        emit?.('room', store.readRoom(roomId))
        state.recordTurn(false)
        return
      }
      // 回合已经结束，这个人的交接不能继续挂着：界面会一直显示“正在安排”，
      // 房间也不会再有人推它。没收口的一律标成失败，交给后面的卡和审计说话。
      for (const item of activeDispatch(store, roomId, stageIndex)) {
        if (item.toMemberId !== memberId) continue
        if (!['created', 'sent', 'working'].includes(item.status)) continue
        if (assignment !== null && item.id === assignment.id) continue
        transitionAssignment(store, item.id, 'failed', { resultText: '回合没有跑完' })
        cancelAssignmentLease({ store, roomId, assignmentId: item.id })
      }
      // 没交回不是“没跑完”：它跑完了，但没有任何结构性提交，平台不拿文字当结果。
      const stopLabel = stopReason === 'incomplete'
        ? '没有交回结果'
        : stopReason === 'stopped' ? '被停下' : stopReason
      store.appendMessage(roomId, {
        kind: 'system',
        text: `${memberDisplayName(room, memberId)} 这一回合没有跑完（${stopLabel}）；这一步还没有交回。`,
        // 重启后基座会重放这一回合；带上 turnId，seed 认得它已经处理过。
        meta: { kind: 'turn_stopped', turnId },
      })
      // 低风险步骤派的是快模型验收。这一拍没跑完就换回强模型再来一次：
      // 快模型用来省时间，不用来省质量；换模型失败也照常往下走。
      const verifierMember = memberOf(room, memberId)
      if (verifierMember?.roleKind === 'verifier' && verifierMember?.body?.fast === true && typeof adjustModel === 'function') {
        try {
          await Promise.resolve(adjustModel(roomId, {
            member: memberId,
            engine: verifierMember.body.engine ?? '',
            model: '',
          }))
          store.appendMessage(roomId, { kind: 'system', text: '验收员这一拍没跑完；换回强模型再核一次。' })
        } catch {}
      }
      // 验收员没跑完：这一拍复核当场作废，不让房间空等下一次超时。
      review.fail?.({
        memberId,
        reason: `${memberDisplayName(room, memberId)} 这一回合没有跑完（${stopReason === 'stopped' ? '被停下' : stopReason}）；这一轮仍未通过。`,
      })
      emit?.('room', store.readRoom(roomId))
      state.recordTurn(false)
      return
    }
    if ((turn.toolCalls ?? 0) === 0 && (turn.reply ?? '') === '') {
      writeTurn('empty')
      if (pendingForMember) {
        state.capturedTurns.add(turnId)
        if (assignment !== null) {
          transitionAssignment(store, assignment.id, 'failed', { resultText: '没有产出' })
          cancelAssignmentLease({ store, roomId, assignmentId: assignment.id })
        }
        store.appendMessage(roomId, {
          kind: 'system',
          text: `${memberDisplayName(room, memberId)} 这一回合没有产出；继续等其它成员。`,
        })
        const done = integrator.settle(memberId, turnId, true)
        if (done !== null) {
          const remaining = done.workers.filter(worker => !done.failed.includes(worker))
          if (remaining.length === 0) {
            systemNotice({ store, roomId, text: '这一步没有产出；待处理。' })
            for (const item of activeDispatch(store, roomId, done.stageIndex)) {
              updateAssignment(store, item.id, { flags: { ...(item.flags ?? {}), stalled: true } })
            }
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
