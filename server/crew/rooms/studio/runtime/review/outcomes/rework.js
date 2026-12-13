import { createHash } from 'node:crypto'
import { sanitizeUntrusted } from '../../../../../../../shared/untrusted-text.js'
import { latestDispatchAssignment, closeAssignment } from '../../../../../assignments.js'
import { memberDisplayName } from '../../../../../members/labels.js'
import { taskPackageOf } from '../../../../../task-package.js'
import { nextObligationAttempt } from '../../../../../work-obligations.js'
import { studioWorkerPrompt } from '../../prompts.js'
import { writeGateContext } from '../../gate-context.js'
import { workspaceOf } from '../../workspace.js'
import { allowedFilesFor } from '../../../delivery/write-boundary.js'
import { missingTurnFactsOf } from '../../../plan/turn-facts.js'
import { holdForMissingFacts } from '../../facts-gate.js'
import { markBlocked } from '../../blocked-write.js'
import { appendHandoffProjection } from '../../projection.js'
import { handoffText } from '../../handoff-text.js'
import { systemNotice } from '../../../../../notices.js'
import { checkFingerprintOf, reworkClauseIdsOf } from '../settle-helpers.js'

// 验收退回：验收员直接交回执行官，规划师不转达退回，只在最后收尾。
// 返工包只带还开着的条款；推不出来时按整步走，不把要求悄悄丢掉。
export const runRework = ctx => {
  const { store, roomId, room, pending, judgment, facts, stepNumber, verdictMessage } = ctx
  const relay = facts.relay
  const stage = facts.stage
  const platformRejected = facts.platformRejected
  const focusClauseIds = reworkClauseIdsOf({
    store,
    roomId,
    room: store.readRoom(roomId) ?? room,
    stageIndex: pending.stage,
  })
  store.appendEvent(roomId, 'review.rework_routed', {
    stage: pending.stage,
    verifier: pending.verifier,
    targets: relay.targets,
    reworksUsed: facts.reworksUsed,
    ...(focusClauseIds.length === 0 ? {} : { focus: focusClauseIds }),
  })
  const parallel = relay.targets.length > 1
  const blockerFindings = (Array.isArray(judgment?.findings) ? judgment.findings : [])
    .filter(item => item !== null && typeof item === 'object' && (item.severity === 'blocker' || item.severity === 'major'))
    .slice(0, 5)
  // 退回不只是一句结论：验收员写的每条问题都带复现方式，执行官先照着跑再改，别按一句话猜。
  const findingLines = blockerFindings.flatMap(item => [
    `- ${sanitizeUntrusted(item.title ?? '问题', 200)}`,
    ...(typeof item.evidence === 'string' && item.evidence.trim() !== '' ? [`  现象：${sanitizeUntrusted(item.evidence, 600)}`] : []),
    ...(typeof item.check === 'string' && item.check.trim() !== '' ? [`  检查：${sanitizeUntrusted(item.check, 400)}`] : []),
  ])
  // 覆盖缺口不是“实现不对”，而是“这条要求没有被检查盯住”：写清楚哪条、为什么。
  const gapLines = facts.gaps
    .map(gap => `- 覆盖缺口 [${sanitizeUntrusted(gap.clauseId ?? '', 40)}]：${sanitizeUntrusted(gap.why ?? '', 300)}`)
  // 退回范围要写死：执行官只修这些，不用把整步再猜一遍。
  const focusLines = focusClauseIds.length === 0 ? [] : [
    `这次返工只覆盖这些没过的要求：${focusClauseIds.map(id => `[${sanitizeUntrusted(id, 40)}]`).join('、')}；其它要求已经验过或归人判断，不要重做。`,
  ]
  const problemLines = [...focusLines, ...findingLines, ...gapLines]
  const baseNote = facts.reason === '' ? '按验收意见重做这一步。' : facts.reason
  const note = problemLines.length === 0
    ? baseNote
    : [
      baseNote,
      `不合格报告（第 ${facts.reworksUsed + 1} 次）：`,
      ...problemLines,
      '先把这些检查加成测试用例（期望值按目标原话写），再改实现，直到它们全绿。',
    ].join('\n')
  const fingerprint = platformRejected ? checkFingerprintOf(pending.acceptance) : ''
  // 同一份检查、同样的输出已经退过一次：再退一次也不会变，交给人定。
  if (fingerprint !== '') {
    const prior = (store.readMessages(roomId) ?? []).filter(message => (
      message.kind === 'rework' &&
      message.meta?.stage === pending.stage &&
      message.meta?.source === 'platform' &&
      message.meta?.checkFingerprint === fingerprint
    ))
    if (prior.length >= 1) {
      store.appendEvent(roomId, 'review.check_stuck', { stage: pending.stage, fingerprint })
      store.appendMessage(roomId, {
        kind: 'system',
        text: '同一条检查两次都没过；这一步交给你定：改验收要求、换一条检查，或者退回重做。',
        meta: { kind: 'check_stuck', stage: pending.stage },
      })
      markBlocked({ store, roomId, emit: ctx.emit, stage: pending.stage, reason: 'check-stuck' })
      return true
    }
  }
  // 返工账本要留下这一笔：预算计数和后续复核的 floor 都只认 rework。
  const reworkNote = store.appendMessage(roomId, {
    kind: 'rework',
    authorId: 'system',
    text: '验收退回，执行官重做。',
    meta: {
      stage: pending.stage,
      // 平台亲手跑出来的拒收（证明跑不起来、反例跑红）记在平台名下，不写成验收员的判定。
      source: platformRejected ? 'platform' : 'verifier',
      ...(fingerprint === '' ? {} : { checkFingerprint: fingerprint }),
      note,
      verdictId: verdictMessage.id,
    },
  })
  // 不合格报告是一等事实：哪条条款、什么现象、怎么复跑、第几次。
  // 它和执行官视图一起送出；不再只发一段说明。
  const ncr = {
    id: `ncr-${verdictMessage.id}`,
    verdictId: verdictMessage.id,
    evidenceId: pending.evidenceId ?? null,
    obligationId: null,
    clauseIds: [...new Set([
      ...focusClauseIds,
      ...facts.gaps.map(gap => gap?.clauseId).filter(Boolean),
    ])],
    findings: blockerFindings.map(item => ({
      title: item.title ?? '',
      severity: item.severity ?? '',
      evidence: item.evidence ?? '',
      check: item.check ?? '',
    })),
    gaps: facts.gaps.map(gap => ({ clauseId: gap?.clauseId ?? '', why: gap?.why ?? '' })),
    reason: facts.reason,
    source: platformRejected ? 'platform' : 'verifier',
    attempt: facts.reworksUsed + 1,
    contractRevision: Number.isInteger(room.plan?.contract?.revision) ? room.plan.contract.revision : null,
    status: 'open',
  }
  try {
    const roundId = (store.readRoom(roomId) ?? room)?.workRound?.id ?? room?.workRound?.id ?? null
    if (roundId !== null) {
      store.appendFacts?.({
        roomId,
        roundId,
        actor: pending.verifier,
        facts: [{ type: 'ncr.opened', idempotencyKey: `ncr:${ncr.id}`, payload: { ncr } }],
      })
    }
  } catch (error) {
    systemNotice({ store, roomId, text: '不合格报告没能落账；重做照常继续。', error, show: false })
  }
  // 返工这一拍缺事实就不发：先核对所有目标，再关旧交接、写义务和投影。
  // 否则旧交接已经关掉、卡也投影了，执行官却没收到活，房间只能等下一次报告“卡住”。
  const reworkRoom = store.readRoom(roomId) ?? room
  const reworkMessages = store.readMessages(roomId)
  // 并行返工时每个成员只带自己那一包被退回的条款；自己的包不在退回范围时按整包重做。
  const focusByTarget = new Map(relay.targets.map(target => {
    if (focusClauseIds.length === 0) return [target, []]
    const parent = latestDispatchAssignment(store, roomId, pending.stage, target)
    const scope = Array.isArray(parent?.context?.clauseIds) ? parent.context.clauseIds : []
    const hit = scope.length === 0 ? focusClauseIds : focusClauseIds.filter(id => scope.includes(id))
    return [target, hit]
  }))
  const reworkTasks = new Map()
  const reworkMissing = new Map()
  for (const target of relay.targets) {
    const targetFocus = focusByTarget.get(target) ?? []
    const task = taskPackageOf({
      room: reworkRoom,
      memberId: target,
      messages: reworkMessages,
      stage,
      stageIndex: pending.stage,
      ...(targetFocus.length === 0 ? {} : { focusClauseIds: targetFocus }),
    })
    const { missing } = missingTurnFactsOf('rework', {
      package: task,
      stageIndex: pending.stage,
      room: reworkRoom,
      messages: reworkMessages,
    })
    if (missing.length > 0) reworkMissing.set(target, missing)
    else reworkTasks.set(target, task)
  }
  if (reworkMissing.size > 0) {
    for (const [target, missing] of reworkMissing) {
      holdForMissingFacts({
        store,
        roomId,
        kind: 'rework',
        stage: pending.stage,
        missing,
        prefix: '重做',
        extra: { evidenceId: pending.evidenceId, memberId: target },
      })
    }
    return true
  }
  // 返工也走持久队列：先收口旧交接/义务，再把这一拍作为 studio.dispatch 效果写进队列。
  // 队列当场跑一次；失败留在队列，监督面和调度器会重试，不再靠一条内存里的 Promise。
  if (typeof ctx.queueWork === 'function') {
    const current = store.readRoom(roomId) ?? room
    const roundId = current.workRound?.id ?? current.activeRoundId ?? null
    const failedObligations = []
    for (const target of relay.targets) {
      const parent = latestDispatchAssignment(store, roomId, pending.stage, target)
      if (parent !== null) closeAssignment(store, parent.id, 'failed')
      const parentObligationId = parent?.context?.obligationId ?? null
      if (typeof parentObligationId === 'string' && parentObligationId !== '') {
        failedObligations.push({
          type: 'obligation.failed',
          idempotencyKey: `obligation:${parentObligationId}:failed:${ncr.id}`,
          payload: { obligationId: parentObligationId, state: 'failed' },
        })
      }
    }
    if (failedObligations.length > 0 && roundId !== null) {
      try {
        store.appendFacts?.({ roomId, roundId, actor: pending.verifier, facts: failedObligations })
      } catch (error) {
        systemNotice({ store, roomId, text: '重做义务没能落账；这一步照常继续。', error, show: false })
      }
    }
    void Promise.resolve(ctx.queueWork({
      stageIndex: pending.stage,
      rework: true,
      note,
      source: 'verifier',
      actor: 'verifier',
      only: relay.targets,
      ...(focusClauseIds.length === 0 ? {} : { focusClauseIds }),
      beat: reworkNote?.id ? { message: reworkNote.id } : null,
      dedupeKey: `studio.dispatch:${roundId}:${pending.stage}:rework:${reworkNote?.id ?? verdictMessage.id}`,
    })).then(queued => {
      if (queued !== true) {
        store.appendMessage(roomId, { kind: 'system', text: '重做已排队；后台会再试。' })
      }
    }).catch(error => {
      systemNotice({ store, roomId, text: '重做没能排队；待处理。', error })
    })
    return true
  }
  const deliveries = relay.targets.map(target => {
    const parent = latestDispatchAssignment(store, roomId, pending.stage, target)
    if (parent !== null) {
      closeAssignment(store, parent.id, 'failed')
    }
    const targetFocus = focusByTarget.get(target) ?? []
    const currentRoom = store.readRoom(roomId) ?? room
    const messages = store.readMessages(roomId)
    // 返工是同一义务的再次履行：关闭旧实例，开一个指回父级的新实例。
    const parentObligationId = parent?.context?.obligationId ?? null
    const obligations = Array.isArray(currentRoom.workRound?.obligations) ? currentRoom.workRound.obligations : []
    const parentObligation = parentObligationId === null
      ? null
      : (obligations.find(item => item?.id === parentObligationId) ?? null)
    const nextObligation = parentObligation === null
      ? null
      : nextObligationAttempt(parentObligation, { reason: 'rework' })
    if (parentObligation !== null || nextObligation !== null) {
      try {
        const roundId = currentRoom.workRound?.id ?? currentRoom.activeRoundId ?? null
        if (roundId !== null) {
          store.appendFacts?.({
            roomId,
            roundId,
            actor: pending.verifier,
            facts: [
              ...(parentObligation === null ? [] : [{
                type: 'obligation.failed',
                idempotencyKey: `obligation:${parentObligation.id}:failed:${ncr.id}`,
                payload: { obligationId: parentObligation.id, state: 'failed' },
              }]),
              ...(nextObligation === null ? [] : [{
                type: 'obligation.created',
                idempotencyKey: `obligation:${nextObligation.id}`,
                payload: { obligation: nextObligation },
              }]),
            ],
          })
        }
      } catch (error) {
        systemNotice({ store, roomId, text: '重做义务没能落账；这一步照常继续。', error, show: false })
      }
    }
    const obligationId = nextObligation?.id ?? parentObligationId ?? null
    // 这一份是上面统一核对过的包；核对和投递必须是同一份。
    const task = reworkTasks.get(target)
    if (task === undefined) return null
    const workspaceCaps = (() => {
      try { return workspaceOf(currentRoom).capabilities?.() ?? {} } catch { return {} }
    })()
    const prompt = studioWorkerPrompt({
      room: currentRoom,
      messages,
      memberId: target,
      stage,
      task,
      index: pending.stage,
      rework: true,
      note,
      readOnly: false,
      workspace: {
        candidate: workspaceCaps.candidate === true,
        parallel,
        isolation: workspaceCaps.isolation,
      },
      port: currentRoom.ports?.[target],
      environment: currentRoom.workspaceEnv?.[target],
    })
    const viewHash = `sha256:${createHash('sha256').update(prompt).digest('hex')}`
    return ctx.handoffTrigger({
      room: currentRoom,
      stage,
      index: pending.stage,
      from: pending.verifier,
      to: target,
      reason: 'rework',
      prompt,
      ...(parallel ? { privateRoom: true } : {}),
      rework: true,
      task,
      context: {
        // 返工只覆盖被退回的条款；没有清单时才按整包/整步。
        clauseIds: targetFocus.length > 0
          ? targetFocus
          : task.workPackage === null
            ? (Array.isArray(stage?.clauseIds) ? stage.clauseIds : [])
            : (Array.isArray(task.workPackage)
              ? task.workPackage.flatMap(item => item.clauseIds ?? [])
              : (task.workPackage.clauseIds ?? [])),
        ...(targetFocus.length === 0 ? {} : { focusClauseIds: targetFocus }),
        viewHash,
        ncrId: ncr.id,
        obligationId,
      },
      parentAssignmentId: parent?.id ?? null,
      beat: { message: String(reworkNote?.id ?? verdictMessage.id) },
      // 新一拍要有自己的 gate-context 和 claimId；旧 claim 不能沿用到返工。
      beforeSend: async assignment => {
        const memberPath = currentRoom.worktrees?.[target] ?? currentRoom.repoPath
        if (typeof memberPath !== 'string' || memberPath === '') {
          store.appendEvent(roomId, 'dispatch.context_unwritten', {
            stage: pending.stage,
            memberId: target,
            assignmentId: assignment.id,
            reason: 'no_workspace',
          })
          return
        }
        // 返工也是新的一拍：成员环境跟着这一回合重写，和正常派发走同一条路径。
        if (typeof ctx.memberEnv === 'function') {
          try {
            await ctx.memberEnv({ room: { id: roomId }, memberId: target, path: memberPath, port: currentRoom.ports?.[target] })
          } catch (error) {
            store.appendEvent(roomId, 'dispatch.env_unwritten', {
              stage: pending.stage,
              memberId: target,
              assignmentId: assignment.id,
              reason: String(error?.message ?? error),
            })
          }
        }
        const claim = {
          files: allowedFilesFor({ room: currentRoom, stage, memberId: target, root: memberPath }) ?? [],
          dispatchId: assignment.id,
        }
        // 写不进去不拦返工：视图本身已经带完整任务；现场留一条可查的记录。
        if (!writeGateContext({ path: memberPath, room: currentRoom, stageIndex: pending.stage, claim, task })) {
          store.appendEvent(roomId, 'dispatch.context_unwritten', {
            stage: pending.stage,
            memberId: target,
            assignmentId: assignment.id,
          })
        }
      },
    }).then(() => target).catch(error => {
      systemNotice({ store, roomId, text: `重做没能交给${memberDisplayName(room, target)}；待处理。`, error })
      return null
    })
  })
  // 换人先落卡：投递失败也要让人看见这一棒交给了谁；同一笔重做只投影一次。
  appendHandoffProjection({
    store,
    roomId,
    room,
    from: pending.verifier,
    targets: relay.targets,
    message: to => handoffText.rework({ names: to.map(target => memberDisplayName(room, target)).join('、@'), stage: stepNumber }),
    meta: {
      stage: pending.stage,
      reason: 'rework',
      dedupeKey: `rework:${pending.stage}:${reworkNote?.id ?? verdictMessage.id}:${relay.targets.join(',')}`,
    },
  })
  void Promise.all(deliveries)
  return true
}
