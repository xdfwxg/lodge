import { blockedEventOf, blockedOf } from '../block.js'
import { createStageIntegrator } from '../delivery/integration.js'
import { createReviewCoordinator } from './review.js'
import { createHandoff } from '../delivery/handoff.js'
import { createStageStarter } from './stage.js'
import { createTurnState } from './turn-state.js'
import { activeDispatchAssignments, currentDispatchAssignment } from '../../../assignments.js'
import { deliverableStageIndex, repoPathOf } from './turn-utils.js'
import { memberIdOfRef } from '../../../room-members.js'
import { createResultMarker } from './result.js'
import { createPlannerRouting } from './planner-routing.js'
import { createTurnCapture } from './turn-capture.js'
import { createResume } from './resume.js'
import { stopAdviceReady } from '../plan/stop-advice.js'
import { systemNotice } from '../../../notices.js'
import { leadMemberOf } from '../../../room-members.js'
import { conflictRepairPrompt } from '../delivery/conflict-repair.js'
import { invalidatesChecks } from '../../../../../shared/contract.js'
import { contractImpactOf, nextContractRevision } from '../../../contract-revision.js'
import { withContractRevision } from '../../../rounds/step-identity.js'
import { workspaceOf } from './workspace.js'
import { sanitizeUntrusted } from '../../../../../shared/untrusted-text.js'
import { allowedFilesFor, grantsOf, reservedFilesFor, withGrants } from '../delivery/write-boundary.js'
import { createBoundaryWatch } from './boundary-watch.js'
import { claimedByOther, scopePathOf, scopeRequestOf } from './scope-request.js'
import { appendFriction, frictionEntry, FRICTION_KIND } from '../../../friction.js'
import { BLOCKED_REASON } from '../../../../../shared/states.js'
import { roundGateOf } from '../round-gate.js'
import { COMMAND_BY } from '../../../../../shared/studio-commands.js'
import { applyRoundEvents } from '../../../rounds/command.js'

// 改契约的那一刻先验例子：在**这份交付**的干净副本上跑一遍——和复核量的是同一份东西。
// 以前在验收员的复核副本上跑：那份可能还停在改动前，例子会被判成“对不上”，
// 平台拿一个假的不一致去问规划师（真房：规划师把 `ls assets` 改对了，平台却只看得到 sheet.png）。
// 拿不到副本就不验（不能凭空判死），拿到就以命令打出来的字为准。

// 实时房间的回合副作用：证据捕获、验收命令、复核请求。
export const createLiveTurns = ({ store, engine = null, roomId, emit, sendToMember, askPlanner = null, files, expireCards = null, writeDiagnostic = null, confirmStage = null, applyPlan = null, rewindStage = null, stopRound = null, resumeRound = null, screenshots = null, attachments = null, memberEnv = null, refreshCapabilities = null, setMembers = null, runCommand = null, queueWork = null }) => {
  const state = createTurnState({ store, roomId, emit })
  // 接上房间时如果卡还开着，基座群聊只留规划师；其余成员等第一次派活再放回。
  const syncDecisionMembers = () => {
    const room = store.readRoom(roomId)
    if (room?.pendingDecision?.status !== 'open') return
    const ids = (room.members ?? []).filter(member => member.role === 'lead').map(member => member.id)
    if (ids.length > 0 && typeof setMembers === 'function') void setMembers(roomId, ids)
  }
  syncDecisionMembers()
  // 第一个活动就说明成员已经在做活；后续存活由监督面按心跳回答。
  const trackTool = message => {
    // 回合回执随终态一起到：先把提交换成完整入参，再让后面的捕获读这份。
    if (message?.kind === 'turn' && message.turn?.receipt !== undefined) {
      state.applyReceipt(message.turn.turnId ?? message.turnId, message.turn.receipt)
    }
    state.trackTool(message)
    if (message?.kind !== 'activity') return
    const room = store.readRoom(roomId)
    if (room === null) return
    const memberId = memberIdOfRef(room, message.authorRef)
    if (memberId === null) return
    // 有人在干活就开始看这棵树；scopeOf 自己判断它是不是有包的执行官。
    boundaryWatch.watch(memberId)
    const request = scopeRequestOf(message)
    if (request !== null) grantScope(memberId, request)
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
    // 这一回合自己的交接：冲突修复的授权随它下发（repairScope），不能只看工作包。
    // 否则冲突里恰好有别人的文件时，唯一被派去修的人一写就被这道门停下。
    const assignment = currentDispatchAssignment(store, roomId, stageIndex, memberId)
    if (assignment === null) return null
    const scope = Array.isArray(assignment.context?.repairScope) ? assignment.context.repairScope : []
    const allowed = withGrants(
      allowedFilesFor({ room, stage, memberId, root, scope }),
      grantsOf({ room, stageIndex, memberId }),
    )
    // 没有包（规划师、验收员、老房间）不归这道门管。
    if (!Array.isArray(allowed)) return null
    return { root, stageIndex, allowed, reserved: reservedFilesFor({ room, stage, memberId, root, scope }) }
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
    const at = Date.now()
    const current = store.readRoom(roomId)
    applyRoundEvents({
      store,
      roomId,
      events: [
        {
          type: 'stage.updated',
          payload: {
            fields: {
              frictions: appendFriction(current?.frictions, frictionEntry({
                stage: stageIndex,
                memberId,
                kind: FRICTION_KIND.writeBoundary,
                detail: `回合中：${files.join('、')}`,
              })),
            },
          },
        },
        blockedEventOf({
          ...blockedOf({
            stage: stageIndex,
            reason: BLOCKED_REASON.boundary,
            source: 'turn',
            memberId,
            files: files.slice(0, 20),
            at,
          }),
        }),
      ],
    })
    // 状态说停了，进程也要真的停；这一步的交回不会再被收下（markResultReady 看 blocked）。
    interruptMember(memberId)
    const updated = store.readRoom(roomId)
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
    const scopeGate = roundGateOf({ room, action: 'scope.request', stageIndex, by: COMMAND_BY.SYSTEM })
    if (scopeGate.ok !== true) {
      store.appendMessage(roomId, { kind: 'system', text: `这次扩包没有生效：${scopeGate.text}。` })
      return
    }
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
    const updated = applyRoundEvents({
      store,
      roomId,
      events: [{
        type: 'stage.scope_granted',
        payload: { stage: stageIndex, memberId, path: normalized },
      }],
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
    memberEnv,
    refreshCapabilities,
    // 中间步骤验收通过就自动收口；最后一步仍走人的确认。
    advanceStage: confirmStage,
    queueWork,
    ...(runCommand === null ? {} : { runCommand }),
  })
  // 验收员指出某条要求既没被检查盯住、也不该交给人时，规划师改这条要求的验收方式；
  // 平台按新方式重新复核（要检查的要求会先退回执行官补命令）。
  const amendAcceptance = async ({ amendments }) => {
    const requested = (Array.isArray(amendments) ? amendments : [])
      .filter(item => item !== null && typeof item === 'object'
        && typeof item.outcomeId === 'string' && item.outcomeId !== ''
        && item.acceptance !== null && typeof item.acceptance === 'object')
    if (requested.length === 0) return { ok: false, error: '没有要改的验收要求' }
    const room = store.readRoom(roomId)
    if (room === null) return { ok: false, error: '房间不在' }
    const amendGate = roundGateOf({ room, action: 'acceptance.amend', by: COMMAND_BY.LEAD })
    if (amendGate.ok !== true) return { ok: false, error: amendGate.text }
    const stageIndex = deliverableStageIndex(room)
    // 改验收方式是一次合同改版：旧版合同保留，新版带 revision/hash/变更记录。
    const currentContract = room.plan?.contract ?? null
    const currentOutcomes = Array.isArray(currentContract?.outcomes) ? currentContract.outcomes : []
    const known = new Set(currentOutcomes.map(outcome => outcome?.id))
    const applied = requested.filter(item => known.has(item.outcomeId))
    const missing = requested.filter(item => !known.has(item.outcomeId)).map(item => item.outcomeId)
    if (applied.length === 0) return { ok: false, error: `契约里没有这些要求：${missing.join('、')}` }
    if (currentContract === null) return { ok: false, error: '契约里没有这条要求，或契约刚变过' }
    const revisionDraft = nextContractRevision({
      contract: {
        ...currentContract,
        outcomes: currentOutcomes.map(outcome => {
          const amendment = applied.find(item => item.outcomeId === outcome?.id)
          return amendment === undefined ? outcome : { ...outcome, acceptance: amendment.acceptance }
        }),
      },
      previous: currentContract,
      actor: 'planner',
      reason: `验收方式更新：${applied.map(item => item.outcomeId).join('、')}`,
    })
    // 改版的影响面随版本事实一起落：改了哪条、落在哪些阶段/义务、哪些旧检查作废。
    const amendedRevision = revisionDraft === null
      ? null
      : {
        ...revisionDraft,
        impact: contractImpactOf({
          before: currentContract,
          after: revisionDraft.contract,
          changes: revisionDraft.changes,
          stages: room.stages,
          obligations: room.workRound?.obligations ?? [],
        }),
      }
    // 契约一改，旧判定就作废：这一步必须按新标准重新复核，不沿用上一票。
    const at = Date.now()
    const changes = []
    const checkFloors = { ...(room.checkFloors ?? {}) }
    for (const amendment of applied) {
      const outcome = currentOutcomes.find(item => item?.id === amendment.outcomeId)
      if (outcome === undefined) continue
      const previousAcceptance = outcome.acceptance
      // 从“人判断”改成“要检查证明”：这条要求之前没有命令，等执行官给一条。
      if (invalidatesChecks(previousAcceptance, amendment.acceptance)) {
        checkFloors[amendment.outcomeId] = at
      }
      changes.push({ outcomeId: amendment.outcomeId, kind: amendment.acceptance.kind })
    }
    if (changes.length === 0) return { ok: false, error: '契约里没有这条要求，或契约刚变过' }
    const nextPlan = amendedRevision === null ? room.plan : { ...room.plan, contract: amendedRevision.contract }
    // 受影响的步骤跟着合同版本走；没受影响的阶段保持原版本，旧结果不陪绑。
    const nextStages = amendedRevision === null
      ? undefined
      : withContractRevision({
        stages: room.stages,
        revision: amendedRevision.revision,
        affectedStages: amendedRevision.impact?.stages,
      })
    const updated = applyRoundEvents({
      store,
      roomId,
      events: [{
        type: 'contract.amended',
        // v2：改版同时换会话边界；v1 旧事件不带这个语义。
        v: 2,
        payload: {
          contractRevision: currentContract.revision,
          plan: nextPlan,
          ...(nextStages === undefined ? {} : { stages: nextStages }),
          checkFloors,
          // 交回的形状重开了，可以再提醒一次补认领/补检查。
          claimNudges: { ...(room.claimNudges ?? {}), [stageIndex]: 0 },
          // 改契约的时间进复核交接的身份：同一份证据按新标准再复核是另一次交接，不能被去重吞掉。
          contractAmendedAt: at,
          changes,
          stage: stageIndex,
        },
      }],
    })
    if (updated === null) return { ok: false, error: '契约里没有这条要求，或契约刚变过' }
    if (amendedRevision !== null) {
      const roundId = (store.readRoom(roomId) ?? room)?.workRound?.id ?? null
      if (roundId !== null) {
        try {
          store.appendFacts?.({
            roomId,
            roundId,
            actor: 'planner',
            facts: [{
              type: 'contract.amended',
              idempotencyKey: `contract:${roundId}:${amendedRevision.revision}:amended`,
              payload: { ...amendedRevision, planRevision: room.planRevision ?? 1 },
            }],
          })
        } catch (error) {
          systemNotice({ store, roomId, text: '合同改版没能落账；复核仍按新要求继续。', error, show: false })
        }
      }
    }
    // 标准变了要看得见：改的是哪条、旧例子是什么、新例子是什么。人只事后否决，
    // 但必须先知道自己否决的是哪一版标准。
    const exampleText = acceptance => (Array.isArray(acceptance?.examples) ? acceptance.examples : [])
      .slice(0, 2)
      .map(example => `「${example.input}」→「${example.expect}」`)
      .join('；')
    const acceptanceText = acceptance => {
      if (acceptance?.kind === 'judgment') return `改由人判断：${acceptance.why}`
      const text = exampleText(acceptance)
      return text === '' ? '改由检查证明' : `新例子：${text}`
    }
    store.appendMessage(roomId, {
      kind: 'system',
      text: `验收方式已更新：${applied.map(item => {
        const before = currentOutcomes.find(outcome => outcome?.id === item.outcomeId)?.acceptance
        const previous = before?.kind === 'evidence' ? exampleText(before) : ''
        return `[${item.outcomeId}] ${acceptanceText(item.acceptance)}${previous === '' ? '' : `（旧例子：${previous}）`}`
      }).join('；')}`,
    })
    if (missing.length > 0) {
      store.appendMessage(roomId, {
        kind: 'system',
        text: `这些要求不在契约里，没有改成：${missing.join('、')}。`,
      })
    }
    emit?.('room', updated)
    try {
      await review.request(stageIndex, { recheck: true })
    } catch (error) {
      systemNotice({ store, roomId, text: '验收要求已更新，但没能重新发起复核；待处理。', error })
      return { ok: false, error: String(error?.message ?? error) }
    }
    return { ok: true }
  }
  const plannerNudges = new Set()
  const planNudges = new Set()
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
    memberEnv,
    queueWork,
  })
  const result = createResultMarker({
    store,
    roomId,
    emit,
    review,
    markProgress: state.markProgress,
    filePort: files,
    retryStage: stageStarter.startStage,
  })
  const routePlannerDecision = createPlannerRouting({ store, roomId, sendToMember, handoff, plannerNudges, expireCards, queueWork, reworkStage: stageStarter.startStage })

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
        applyRoundEvents({ store, roomId, events: [{ type: 'planner.stop_advice', payload: { advice: null } }] })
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
    applyRoundEvents({
      store,
      roomId,
      events: [{
        type: 'planner.stop_advice',
        payload: { stage: stageIndex, reason: advice.reason, advice: { reason: advice.reason, stage: stageIndex, at: Date.now() } },
      }],
    })
    return maybeStop()
  }

  const capture = createTurnCapture({ store, roomId, emit, files, state, integrator, review, routePlannerDecision, markResultReady: result.markResultReady, confirmStage, applyPlan, rewindStage, adviseStop, resumeRound, writeDiagnostic, setMembers, sendToMember, planNudges, amendAcceptance })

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
    queueWork,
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
    busyReview: review.isBusy,
    dropReview: review.drop,
    dispose,
  }
}
