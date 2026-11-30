import { createStageIntegrator } from '../delivery/integration.js'
import { createReviewCoordinator } from '../acceptance/review.js'
import { createHandoff } from '../delivery/handoff.js'
import { createStageStarter } from '../plan/stage.js'
import { createTurnState } from '../plan/turn-state.js'
import { activeDispatchAssignments } from '../../../assignments.js'
import { cancelAssignmentLease } from '../plan/assignment-lease.js'
import { deliverableStageIndex, memberForRef, repoPathOf } from './turn-utils.js'
import { createResultMarker } from './result.js'
import { createPlannerRouting } from './planner-decision.js'
import { createTurnCapture } from './turn-capture.js'
import { createResume } from './resume.js'
import { stopAdviceReady } from '../plan/stop-advice.js'
import { systemNotice } from '../../../notices.js'
import { leadMemberOf } from '../../../room-members.js'
import { conflictRepairPrompt } from '../delivery/conflict-repair.js'
import { invalidatesChecks } from '../../../../../shared/contract.js'
import { probeExamples } from '../acceptance/acceptance-checks.js'
import { workspaceOf } from './workspace.js'
import { exampleWrittenUnmetPrompt } from '../acceptance/example-prompt.js'
import { sanitizeUntrusted } from '../../../../../shared/untrusted-text.js'
import { allowedFilesFor, grantsOf, reservedFilesFor, withGrants } from '../delivery/write-boundary.js'
import { createBoundaryWatch } from './boundary-watch.js'
import { claimedByOther, scopePathOf, scopeRequestOf } from './scope-request.js'
import { appendFriction, frictionEntry, FRICTION_KIND } from '../../../friction.js'
import { BLOCKED_REASON } from '../../../../../shared/states.js'

// 改契约的那一刻先验例子：在**这份交付**的干净副本上跑一遍——和复核量的是同一份东西。
// 以前在验收员的复核副本上跑：那份可能还停在改动前，例子会被判成“对不上”，
// 平台拿一个假的不一致去问规划师（真房：规划师把 `ls assets` 改对了，平台却只看得到 sheet.png）。
// 拿不到副本就不验（不能凭空判死），拿到就以命令打出来的字为准。
const probeAmendedExamples = async ({ room, messages, stageIndex, acceptance, runCommand }) => {
  const workspace = workspaceOf(room)
  const result = [...(messages ?? [])].reverse().find(message => (
    message?.kind === 'evidence' &&
    message.meta?.kind === 'result' &&
    (message.meta?.stage ?? 0) === stageIndex
  ))
  const ref = result?.meta?.candidate ?? result?.meta?.head ?? null
  const source = typeof room.sourceRepo === 'string' && room.sourceRepo !== '' ? room.sourceRepo : room.repoPath
  if (typeof ref !== 'string' || ref === '' || typeof workspace.isolatedCopy !== 'function') return null
  let copy = null
  try {
    copy = workspace.isolatedCopy({ source, ref })
    const summary = await probeExamples({ examples: acceptance.examples, cwd: copy.path, ...(typeof runCommand === 'function' ? { runCommand } : {}) })
    return summary?.status === 'mismatched' ? summary : null
  } catch {
    return null
  } finally {
    if (copy !== null) {
      try { workspace.removeIsolatedCopy({ source, copy }) } catch {}
    }
  }
}

// 实时房间的回合副作用：证据捕获、验收命令、复核请求。
export const createLiveTurns = ({ store, engine = null, roomId, emit, sendToMember, askPlanner = null, files, expireCards = null, writeDiagnostic = null, confirmStage = null, applyPlan = null, adjustModel = null, rewindStage = null, stopRound = null, resumeRound = null, screenshots = null, attachments = null, setMembers = null, runCommand = null }) => {
  const state = createTurnState({ store, roomId, emit })
  // 接上房间时如果卡还开着，基座群聊只留规划师；其余成员等第一次派活再放回。
  const syncDecisionMembers = () => {
    const room = store.readRoom(roomId)
    if (room?.pendingDecision?.status !== 'open') return
    const ids = (room.members ?? []).filter(member => member.role === 'lead').map(member => member.id)
    if (ids.length > 0 && typeof setMembers === 'function') void setMembers(roomId, ids)
  }
  syncDecisionMembers()
  // 第一个活动就说明成员已经在做活；成员级计时到此为止，后面的长回合交给阶段截止。
  const trackTool = message => {
    // 回合回执随终态一起到：先把提交换成完整入参，再让后面的捕获读这份。
    if (message?.kind === 'turn' && message.turn?.receipt !== undefined) {
      state.applyReceipt(message.turn.turnId ?? message.turnId, message.turn.receipt)
    }
    state.trackTool(message)
    if (message?.kind !== 'activity') return
    const room = store.readRoom(roomId)
    if (room === null) return
    const memberId = memberForRef(room, message.authorRef)
    if (memberId === null) return
    // 有人在干活就开始看这棵树；scopeOf 自己判断它是不是有包的执行官。
    boundaryWatch.watch(memberId)
    const request = scopeRequestOf(message)
    if (request !== null) grantScope(memberId, request)
    const stageIndex = deliverableStageIndex(room)
    const active = activeDispatchAssignments(store, roomId, stageIndex)
      .filter(item => item.toMemberId === memberId && ['sent', 'working'].includes(item.status))
    if (active.length === 1) cancelAssignmentLease({ store, roomId, assignmentId: active[0].id })
  }
  // 超时停人：状态判了“已停止”，进程也要真的停；找不到运行中的回合就当已经停了。
  const interruptMember = memberId => {
    const room = store.readRoom(roomId)
    const ref = (room?.members ?? []).find(member => member.id === memberId)?.body?.ref
    if (typeof ref !== 'string' || ref === '') return
    if (typeof engine?.interruptBot !== 'function') return
    void engine.interruptBot(ref, {}).catch(() => {})
  }
  // 回合进行中的写边界：包外的已跟踪文件一被改、被删，就停在这一秒，不等交回。
  // 交回时的那道（runtime/result.js）仍保留作最后一道；两处读同一份放行（scopeGrants）。
  const boundaryScopeOf = memberId => {
    const room = store.readRoom(roomId)
    if (room === null) return null
    const stageIndex = deliverableStageIndex(room)
    const stage = room.stages?.[stageIndex] ?? null
    const root = repoPathOf(room, memberId)
    if (root === null) return null
    // 只有 git 副本能按“已跟踪文件”实时对账；非 git 工作区交给交回时那道。
    const provider = workspaceOf(room)
    if (provider.capabilities().vcs !== 'git' || typeof provider.changes !== 'function') return null
    const working = activeDispatchAssignments(store, roomId, stageIndex)
      .some(item => item.toMemberId === memberId && ['sent', 'working'].includes(item.status))
    if (!working) return null
    const allowed = withGrants(
      allowedFilesFor({ room, stage, memberId, root }),
      grantsOf({ room, stageIndex, memberId }),
    )
    // 没有包（规划师、验收员、老房间）不归这道门管。
    if (!Array.isArray(allowed)) return null
    return { root, stageIndex, allowed, reserved: reservedFilesFor({ room, stage, memberId, root }) }
  }
  const boundaryChangesOf = memberId => {
    const room = store.readRoom(roomId)
    if (room === null) return null
    const root = repoPathOf(room, memberId)
    if (root === null) return null
    return workspaceOf(room).changes({ path: root })
  }
  const boundaryViolation = ({ memberId, stageIndex, files }) => {
    store.appendMessage(roomId, {
      kind: 'system',
      text: `这一步改了这一步之外的文件，已经停下：${files.slice(0, 5).join('、')}。要改它们，先申请；申请不到就写进交回摘要，让规划师重新安排。`,
      meta: { kind: 'writer_stopped', stage: stageIndex, memberId, files: files.slice(0, 20) },
    })
    store.updateRound(roomId, current => {
      current.frictions = appendFriction(current.frictions, frictionEntry({
        stage: stageIndex,
        memberId,
        kind: FRICTION_KIND.writeBoundary,
        detail: `回合中：${files.join('、')}`,
      }))
      current.blocked = { stage: stageIndex, reason: BLOCKED_REASON.boundary, source: 'turn', memberId, files: files.slice(0, 20), at: Date.now() }
      return { events: [{ type: 'stage.blocked', payload: { stage: stageIndex, reason: BLOCKED_REASON.boundary, source: 'turn', memberId } }] }
    })
    // 状态说停了，进程也要真的停；这一步的交回不会再被收下（markResultReady 看 blocked）。
    interruptMember(memberId)
    const updated = store.readRoom(roomId)
    for (const item of activeDispatchAssignments(store, roomId, stageIndex)) {
      if (item.toMemberId === memberId && ['sent', 'working'].includes(item.status)) {
        cancelAssignmentLease({ store, roomId, assignmentId: item.id })
      }
    }
    if (updated !== null) emit?.('room', updated)
  }
  const boundaryWatch = createBoundaryWatch({
    scopeOf: boundaryScopeOf,
    changesOf: boundaryChangesOf,
    onViolation: boundaryViolation,
  })

  // 执行官在回合里当场申请扩包：归别人包的不批；其余的记进轮次，两处边界读同一份。
  const grantScope = (memberId, { path, why }) => {
    const room = store.readRoom(roomId)
    if (room === null) return
    const stageIndex = deliverableStageIndex(room)
    const stage = room.stages?.[stageIndex] ?? null
    const root = repoPathOf(room, memberId)
    const normalized = scopePathOf(path, root)
    if (normalized === null) {
      store.appendMessage(roomId, { kind: 'system', text: `申请的文件不在这个工作文件夹里：${path.slice(0, 80)}。` })
      return
    }
    const reserved = reservedFilesFor({ room, stage, memberId, root })
    if (claimedByOther(normalized, reserved)) {
      store.appendMessage(roomId, { kind: 'system', text: `申请被拒：${normalized} 归另一位执行官。把它写进交回摘要，让规划师另外安排。` })
      return
    }
    const updated = store.updateRound(roomId, current => {
      const byStage = { ...(current.scopeGrants ?? {}) }
      const byMember = { ...(byStage[stageIndex] ?? {}) }
      byMember[memberId] = [...new Set([...(byMember[memberId] ?? []), normalized])]
      byStage[stageIndex] = byMember
      current.scopeGrants = byStage
      return { events: [{ type: 'scope.granted', payload: { stage: stageIndex, memberId, path: normalized } }] }
    })
    if (updated === null) return
    store.appendMessage(roomId, {
      kind: 'system',
      text: `放行：${normalized} 不在这一步要改的文件里${why === '' ? '' : `，原因：${why}`}；它会算进这次交付。`,
      meta: { kind: 'scope_granted', stage: stageIndex, memberId, path: normalized },
    })
    emit?.('room', updated)
  }

  const handoff = createHandoff({ store, roomId, sendToMember, emit })
  const review = createReviewCoordinator({
    store,
    roomId,
    emit,
    sendToMember,
    handoff,
    previews: screenshots,
    attachments,
    // 中间步骤验收通过就自动收口；最后一步仍走人的确认。
    advanceStage: confirmStage,
    ...(runCommand === null ? {} : { runCommand }),
  })
  // 验收员指出某条要求既没被检查盯住、也不该交给人时，规划师改这条要求的验收方式；
  // 平台按新方式重新复核（要检查的要求会先退回执行官补命令）。
  const amendAcceptance = async ({ outcomeId, acceptance }) => {
    const room = store.readRoom(roomId)
    if (room === null) return { ok: false, error: '房间不在' }
    const stageIndex = deliverableStageIndex(room)
    // 只换了例子（kind 仍是 evidence）：旧命令照旧算数，验收员对同一份交付的通过也还能沿用。
    let reusePass = false
    const updated = store.updateRound(roomId, current => {
      const outcome = (current.plan?.contract?.outcomes ?? []).find(item => item?.id === outcomeId)
      if (outcome === undefined) return null
      const previousAcceptance = outcome.acceptance
      outcome.acceptance = acceptance
      // 从“人判断”改成“要检查证明”：这条要求之前没有命令，等执行官给一条。
      // 本来就是 evidence、只换了例子：旧命令照旧算数——例子由平台自己跑，
      // 检查负责的是绑定这次改动，两件事不互相作废。
      if (invalidatesChecks(previousAcceptance, acceptance)) {
        current.checkFloors = { ...(current.checkFloors ?? {}), [outcomeId]: Date.now() }
      } else {
        reusePass = previousAcceptance?.kind === 'evidence' && acceptance.kind === 'evidence'
      }
      // 交回的形状重开了，可以再提醒一次补认领/补检查。
      current.claimNudges = { ...(current.claimNudges ?? {}), [stageIndex]: 0 }
      // 改契约的时间进复核交接的身份：同一份证据按新标准再复核是另一次交接，不能被去重吞掉。
      current.contractAmendedAt = Date.now()
      return { events: [{ type: 'contract.amended', payload: { outcomeId, kind: acceptance.kind, stage: stageIndex } }] }
    })
    if (updated === null) return { ok: false, error: '契约里没有这条要求，或契约刚变过' }
    store.appendMessage(roomId, {
      kind: 'system',
      text: `验收方式已更新：[${outcomeId}] ${acceptance.kind === 'judgment' ? `改由人判断：${acceptance.why}` : '改由检查证明'}`,
    })
    emit?.('room', updated)
    // 例子验真：改契约的这一刻就在现在的交付上跑一遍。
    // 对不上只有两种结局——交付错了（退回执行官）或例子写错了（规划师必须照实改）。
    // 不验，就只能等下一步复核再猜一次：真房为此来回两趟、白跑四分钟。
    const probed = acceptance.kind === 'evidence' && Array.isArray(acceptance.examples)
      ? await probeAmendedExamples({
        room: updated,
        messages: store.readMessages(roomId),
        stageIndex,
        acceptance,
        runCommand,
      })
      : null
    if (probed !== null) {
      const failures = probed.failures.slice(0, 3)
      store.appendEvent(roomId, 'contract.example_mismatch', {
        outcomeId,
        stage: stageIndex,
        failures,
      })
      // 交付从上次检查到现在没动过，例子是契约的主人刚写的：对不上，先让写它的人照实改。
      // 真房：规划师把 900x300 写成「900 900」，平台却按「按例子改实现」派给执行官；
      // 执行官为了找个说法去 `find /` 扫全盘，五分钟没有回音，整步白停。
      // 事实归平台，判断归主人：平台给实测输出，规划师照实改例子，或认定交付错了再退回。
      const lead = leadMemberOf(updated)?.id
      const asked = (store.readMessages(roomId) ?? []).filter(message => (
        message.meta?.kind === 'example_written_unmet' && message.meta?.outcomeId === outcomeId
      )).length
      if (typeof lead !== 'string' || lead === '' || asked >= 2) {
        store.appendMessage(roomId, {
          kind: 'system',
          text: '新写的例子和现在的交付两次都对不上；这一步交给你定：让执行官重做，或把例子改成真实输出。',
          meta: { kind: 'example_stuck', stage: stageIndex, outcomeId },
        })
        store.appendEvent(roomId, 'contract.example_stuck', { outcomeId, stage: stageIndex })
        return { ok: false, error: '例子和现在的交付两次都对不上' }
      }
      store.appendMessage(roomId, {
        kind: 'system',
        text: [
          '新写的例子在现在的交付上跑了一遍，对不上：',
          ...failures.map(item => `- ${sanitizeUntrusted(item.input, 200)}：期望「${sanitizeUntrusted(item.expect, 200)}」，实际「${sanitizeUntrusted(item.actual, 200)}」`),
          '交给规划师照实改。',
        ].join('\n'),
        meta: { kind: 'example_written_unmet', stage: stageIndex, outcomeId },
      })
      const stage = updated.stages?.[stageIndex]
      void Promise.resolve(handoff.trigger({
        room: updated,
        stage,
        index: stageIndex,
        from: 'system',
        to: lead,
        reason: 'decision',
        prompt: exampleWrittenUnmetPrompt({
          stageIndex,
          stageTitle: stage?.title ?? '',
          failures,
        }),
        // 同一份例子被改了又改：每次问都是新问题，不能被上一次的去重挡住。
        // 「再问一次」本身就是新的一拍：交给人门禁的 fresh，而不是拼一个可能撞上的字符串。
        beat: { fresh: true },
      })).catch(error => {
        systemNotice({ store, roomId, text: '例子和交付对不上，但没能交给规划师；待处理。', error })
      })
      return { ok: true, rework: true }
    }
    try {
      await review.request(stageIndex, { recheck: true, reusePass })
    } catch (error) {
      systemNotice({ store, roomId, text: '验收要求已更新，但没能重新发起复核；待处理。', error })
      return { ok: false, error: String(error?.message ?? error) }
    }
    return { ok: true }
  }
  const plannerNudges = new Set()
  const planNudges = new Set()
  const result = createResultMarker({
    store,
    roomId,
    review,
    markProgress: state.markProgress,
    filePort: files,
  })
  const integrator = createStageIntegrator({
    store,
    roomId,
    emit,
    markProgress: state.markProgress,
    requestReview: review.request,
    // 合并冲突先派给负责这一包的执行官：他在自己的副本里合并集成分支、解开、提交。
    repair: async ({ room, stage, stageIndex, worker, conflict }) => handoff.trigger({
      room,
      stage,
      index: stageIndex,
      from: leadMemberOf(room)?.id ?? 'you',
      to: worker,
      reason: 'rework',
      prompt: conflictRepairPrompt({ room, stage, stageIndex, conflict }),
      rework: true,
      // 这一回合能写哪些冲突文件随交接一起下发：回合里它不可变，不靠房间账本现推
      // （别的执行官先合成功会清掉 stageRepairs，正在跑的修复回合就会被自己的边界退回去）。
      context: { repairScope: (Array.isArray(conflict?.files) ? conflict.files : []).slice(0, 12) },
      // 第几次冲突是房间账本上的事实：同一次冲突重放去重，新的冲突是新的一拍。
      beat: { attempt: Math.max(1, Number(conflict.attempts) || 1) },
    }),
  })
  const stageStarter = createStageStarter({
    store,
    roomId,
    emit,
    handoff,
    askPlanner,
    integrate: integrator.integrate,
    enqueue: integrator.enqueue,
    interrupt: interruptMember,
  })
  const pendingTimers = new Set()
  const schedule = (fn, ms) => {
    const timer = setTimeout(() => {
      pendingTimers.delete(timer)
      fn()
    }, ms)
    timer.unref?.()
    pendingTimers.add(timer)
    return timer
  }

  const routePlannerDecision = createPlannerRouting({ store, roomId, sendToMember, handoff, plannerNudges, schedule, expireCards })

  // 规划师的停止是建议：没有进行中的执行/复核时才真正停，正在跑的回合不打断。
  let stopping = false
  const maybeStop = () => {
    if (stopping) return { ok: false, deferred: true }
    if (typeof stopRound !== 'function') return { ok: false }
    const room = store.readRoom(roomId)
    const advice = room?.stopAdvice ?? room?.workRound?.stopAdvice
    if (advice === undefined || advice === null) return { ok: false }
    const stageIndex = deliverableStageIndex(room)
    const assignments = activeDispatchAssignments(store, roomId, stageIndex)
    if (!stopAdviceReady({ assignments, reviewBusy: review.isBusy() })) return { ok: false, deferred: true }
    stopping = true
    const settle = stopped => {
      stopping = false
      if (stopped?.ok === true) {
        store.updateRound(roomId, current => {
          current.stopAdvice = null
          return { events: [] }
        })
      }
      return stopped ?? { ok: false }
    }
    try {
      return Promise.resolve(stopRound(roomId, { reason: advice.reason })).then(settle).catch(error => {
        stopping = false
        systemNotice({ store, roomId, text: '停止没成功，再试一次。', error })
        return { ok: false }
      })
    } catch (error) {
      stopping = false
      systemNotice({ store, roomId, text: '停止没成功，再试一次。', error })
      return { ok: false }
    }
  }

  const adviseStop = advice => {
    const room = store.readRoom(roomId)
    const stageIndex = deliverableStageIndex(room)
    store.appendMessage(roomId, {
      kind: 'system',
      text: `规划师建议停下：${advice.reason}。系统会在没有进行中的执行和复核时停住。`,
    })
    store.updateRound(roomId, current => {
      current.stopAdvice = { reason: advice.reason, stage: stageIndex, at: Date.now() }
      return { events: [{ type: 'planner.stop_advice', payload: { stage: stageIndex, reason: advice.reason } }] }
    })
    return maybeStop()
  }

  const capture = createTurnCapture({ store, roomId, emit, files, state, integrator, review, routePlannerDecision, markResultReady: result.markResultReady, confirmStage, applyPlan, adjustModel, rewindStage, adviseStop, resumeRound, writeDiagnostic, setMembers, sendToMember, planNudges, amendAcceptance, retryStage: stageStarter.startStage })

  // 每个回合结束后都看一眼：建议停下的那一轮，等最后一位在跑的成员交回后再停。
  const captureTurn = (...args) => {
    const captured = capture(...args)
    if (captured !== null && typeof captured?.then === 'function') {
      return captured.finally(() => { void maybeStop() })
    }
    void maybeStop()
    return captured
  }

  // 服务重启后以已落盘的消息为准续跑：缺回合就重新派发，待复核就重发请求，待集成就先合并。
  const resumeOnce = createResume({
    store,
    roomId,
    emit,
    sendToMember,
    integrator,
    review,
    stageStarter,
    markResultReady: result.markResultReady,
    confirmStage,
  })

  const resume = async options => {
    try {
      await resumeOnce(options)
    } catch (error) {
      systemNotice({ store, roomId, text: '上次没做完的这一步没能继续；待处理。', error })
    }
  }

  const dispose = () => {
    boundaryWatch.dispose()
    stageStarter.dispose?.()
    for (const timer of pendingTimers) clearTimeout(timer)
    pendingTimers.clear()
    plannerNudges.clear()
    planNudges.clear()
  }

  return {
    seed: state.seed,
    trackTool,
    captureTurn,
    adviseStop,
    maybeStop,
    resume,
    requestReview: review.request,
    resolveMerged: integrator.resolve,
    startStage: stageStarter.startStage,
    watchStageTimeout: stageStarter.watchStageTimeout,
    expireStage: stageStarter.timeoutStage,
    expireAssignment: stageStarter.expireAssignment,
    busyReview: review.isBusy,
    dispose,
  }
}
