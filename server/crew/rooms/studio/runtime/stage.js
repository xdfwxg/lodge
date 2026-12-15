import { leadMemberOf, workerIds } from '../../../room-members.js'
import { activeDispatchAssignments, closeReasonOf, latestDispatchAssignment } from '../../../assignments.js'
import { writeGateContext } from './gate-context.js'
import { dispatchOf } from '../../../assignment-projections.js'
import { activeStageReadOnly } from './turn-utils.js'
import { memberDisplayName } from '../../../members/labels.js'
import { workspaceOf } from './workspace.js'
import { studioWorkerPrompt } from './prompts.js'
import { systemNotice } from '../../../notices.js'
import { isBaseBusy } from '../../../base-busy.js'
import { appendHandoffProjection } from './projection.js'
import { handoffText } from './handoff-text.js'
import { historyBriefOf } from '../delivery/history-brief.js'
import { sanitizeUntrusted } from '../../../../../shared/untrusted-text.js'
import { humanLabelOf } from '../../../human-name.js'
import { usageBudgetExceeded } from '../../../../../shared/usage.js'
import { pauseForBudget } from '../../../rounds/budget.js'
import { allowedFilesFor } from '../delivery/write-boundary.js'
import { beginWriteGuard } from '../../../workspace/guard.js'
import { decideStageDispatch } from '../plan/dispatch-decision.js'
import { taskPackageOf } from '../../../task-package.js'
import { missingTurnFactsOf } from '../plan/turn-facts.js'
import { holdForMissingFacts } from './facts-gate.js'
import { DECISION_STATUS } from '../../../../../shared/decision.js'
import { stepNumberAt, stepTitleOf } from '../../../../../shared/step-label.js'

// 规划师只在“人带着新决定重做”时补一句；验收员的退回理由已经随交接发出，
// 不再为它多开一个规划师回合（会和执行官抢同一个群聊回合）。
// 房间还在等人拍板时也不叫它——否则每一拍都叫一次，规划师只会反复提交已经定过的方案。
// 旁白是 best-effort，不能变成派活的前置条件。
export const plannerNarrationWanted = ({ rework = false, note = '', room = null, source = 'you' } = {}) => (
  rework === true &&
  source === 'you' &&
  typeof note === 'string' && note.trim() !== '' &&
  room?.pendingDecision?.status !== DECISION_STATUS.open &&
  !(typeof room?.openQuestion === 'string' && room.openQuestion.trim() !== '')
)
import { nextDispatchObligation, openObligationOf } from '../../../work-obligations.js'
import { WAIT_KIND, openWait } from '../../../waits.js'
import { applyRoundEvents } from '../../../rounds/command.js'

// 重做的“这一拍”由最近一条重做消息标识；同一拍重放幂等，新一拍必须重新派发。
const reworkBeatOf = (store, roomId, stageIndex) => {
  const messages = store.readMessages(roomId)
  for (let at = messages.length - 1; at >= 0; at -= 1) {
    const message = messages[at]
    if (message.kind === 'rework' && (message.meta?.stage ?? 0) === stageIndex && typeof message.id === 'string') {
      return message.id
    }
  }
  return ''
}

export const createStageStarter = ({ store, roomId, emit, handoff = null, sendToMember = null, askPlanner = null, integrate, enqueue, memberEnv = null, queueWork = null }) => {
  const handoffTrigger = handoff?.trigger ?? (async ({ to, prompt }) => sendToMember?.(to, prompt))
  const startStage = async (room, index, { note = '', source = 'you', rework = false, retry = false, only = null, beat = null, focusClauseIds = null } = {}) => {
    const stage = room.stages[index]
    if (stage?.kind !== 'deliverable') return
    const stepNumber = stepNumberAt(room.stages, index) ?? index + 1
    const handoffCopy = (to, many = false) => {
      const names = to.map(id => memberDisplayName(room, id)).join('、@')
      const title = sanitizeUntrusted(stage.title, 120)
      if (rework) return handoffText.rework({ names, stage: stepNumber, title })
      if (retry) return handoffText.retry({ names, stage: stepNumber, title })
      return handoffText.dispatch({ names, stage: stepNumber, title, many })
    }
    if (usageBudgetExceeded(room)) {
      // 暂停是房间的状态，不是轮次的：写进轮次视图读不到，房间会假装还在跑。
      pauseForBudget({ store, emit, roomId, detail: { stage: index } })
      return
    }
    // 开工前给每棵树拍一张底：这一阶段里别人的树不该被当前说话的人改动。
    beginWriteGuard(room)
    // 验收要能判断“执行者自己 commit 了但工作树干净”的新交付；按阶段记下起始 HEAD。
    // 重做时沿用第一次记下的起点，不能被上一轮被退回的结果顶掉。
    const storedBase = typeof room.stageBases?.[index] === 'string' ? room.stageBases[index] : ''
    const stageBase = storedBase !== ''
      ? storedBase
      : (typeof room.repoPath === 'string' && room.repoPath !== '' && typeof workspaceOf(room).head === 'function'
        ? workspaceOf(room).head({ path: room.repoPath })
        : null)
    // 非 git 工作区没有 HEAD；记下阶段起点的文件清单，交付时才能算出“这次改了什么”。
    const storedManifest = Array.isArray(room.stageBaseManifests?.[index]) ? room.stageBaseManifests[index] : null
    const stageManifest = storedManifest ?? (
      typeof room.repoPath === 'string' && room.repoPath !== '' && typeof workspaceOf(room).manifest === 'function'
        ? workspaceOf(room).manifest({ path: room.repoPath })
        : null
    )
    if (
      (typeof stageBase === 'string' && stageBase !== '') ||
      Array.isArray(stageManifest) ||
      room.blocked?.stage === index ||
      room.mergeConflict?.stage === index
    ) {
      const events = []
      if (typeof stageBase === 'string' && stageBase !== '' && storedBase === '') {
        events.push({ type: 'stage.base', payload: { stage: index, base: stageBase } })
      }
      if (Array.isArray(stageManifest) && storedManifest === null) {
        events.push({ type: 'stage.base', payload: { stage: index, manifest: stageManifest } })
      }
      if (room.blocked?.stage === index) events.push({ type: 'stage.unblocked', payload: { stage: index } })
      // 重做会把冲突现场一起丢掉；旧冲突和旧的“人已解决”标记不能拦住新一轮的合并。
      if (room.mergeConflict?.stage === index || room.mergeResolved?.stage === index) {
        events.push({ type: 'merge.resolved', payload: { stage: index } })
      }
      if (events.length > 0) applyRoundEvents({ store, roomId, events })
    }
    const workspaceCaps = workspaceOf(room).capabilities()
    const readOnly = activeStageReadOnly(room) || stage.readOnly === true
    const cancelledMemberIds = activeDispatchAssignments(store, roomId, index)
      .filter(item => closeReasonOf(item) === 'cancelled')
      .map(item => item.toMemberId)
    const dispatch = decideStageDispatch({
      room,
      stage,
      index,
      workers: workerIds(room),
      only,
      cancelledMemberIds,
      workspaceCaps,
      readOnly,
    })
    if (dispatch.action === 'no-workers') {
      // 启动态只有规划师；等组队工具把成员开出来再派活，不把房间打崩。
      store.appendMessage(roomId, { kind: 'system', text: '这一步还没有执行官；等规划师组队后再开始。' })
      return
    }
    if (dispatch.action === 'no-assignees') throw new Error('这次分配没有可执行的成员')
    const assignees = dispatch.assignees
    const parallel = dispatch.parallel
    const targetsByMember = new Map(dispatch.targets.map(item => [item.memberId, item]))
    const messages = store.readMessages(roomId)
    // 派活的单位是义务，不是“给某个成员发一条消息”：先确保每个目标有一份 open 义务。
    const ensureObligations = targets => {
      const current = store.readRoom(roomId) ?? room
      const roundId = current.workRound?.id ?? current.activeRoundId ?? null
      if (roundId === null) return new Map()
      const existing = Array.isArray(current.workRound?.obligations) ? current.workRound.obligations : []
      const ids = new Map()
      const facts = []
      const stagePackages = Array.isArray(stage?.packages) ? stage.packages : []
      for (const target of targets) {
        // 包的稳定身份是它在阶段里的位置，不是这一次派发的相对顺序：
        // 只重派一部分人时，同一个包不能因为数组下标变了就换一条义务。
        const packageIndex = Array.isArray(target.workPackage)
          ? -1
          : stagePackages.indexOf(target.workPackage)
        const semanticKey = `execute:${index}:${packageIndex >= 0 ? packageIndex : 'all'}:${target.workPackage?.title ?? target.memberId}`
        const hit = openObligationOf({
          obligations: existing,
          kind: 'execute',
          stage: index,
          ownerMemberId: target.memberId,
          semanticKey,
        })
        if (hit !== null) {
          ids.set(target.memberId, hit.id)
          continue
        }
        const obligation = nextDispatchObligation({
          obligations: existing,
          kind: 'execute',
          semanticKey,
          stage: index,
          ownerMemberId: target.memberId,
          contractRevision: current.stages?.[index]?.contractRevision ?? current.plan?.contract?.revision ?? null,
          planRevision: current.planRevision ?? 1,
          scope: {
            packageIndex,
            packageTitle: target.workPackage?.title ?? '',
            clauseIds: Array.isArray(target.clauseIds) ? target.clauseIds : [],
          },
        })
        facts.push({ type: 'obligation.created', idempotencyKey: `obligation:${obligation.id}`, payload: { obligation } })
        ids.set(target.memberId, obligation.id)
      }
      if (facts.length > 0) {
        try {
          store.appendFacts?.({ roomId, roundId, actor: 'platform', facts })
        } catch (error) {
          systemNotice({ store, roomId, text: '派活义务没能落账；这一步照常继续。', error, show: false })
        }
      }
      return ids
    }
    const obligationIds = ensureObligations(dispatch.targets)
    // 返工只重讲还开着的要求；不在清单里的条款已经验过或归人，不再塞给执行官。
    const focus = rework && Array.isArray(focusClauseIds) && focusClauseIds.length > 0
      ? [...new Set(focusClauseIds)]
      : null
    // 并行时每个成员只带自己包里被退回的那几条；自己的包不在退回范围时按整包派发。
    const focusFor = worker => {
      if (focus === null) return null
      const scope = Array.isArray(targetsByMember.get(worker)?.clauseIds)
        ? targetsByMember.get(worker).clauseIds
        : []
      if (scope.length === 0) return focus
      const hit = focus.filter(id => scope.includes(id))
      return hit.length === 0 ? null : hit
    }
    const taskPackages = new Map()
    // 一次派发只投影一次：prompt、gate-context 和投递拿到的是同一个对象。
    const taskFor = worker => {
      if (taskPackages.has(worker)) return taskPackages.get(worker)
      const target = targetsByMember.get(worker)
      const workerFocus = focusFor(worker)
      const task = taskPackageOf({
        room,
        memberId: worker,
        messages,
        stage,
        workPackage: target?.workPackage ?? null,
        stageIndex: index,
        ...(workerFocus === null ? {} : { focusClauseIds: workerFocus }),
      })
      task.identity.obligationId = obligationIds.get(worker) ?? null
      taskPackages.set(worker, task)
      return task
    }
    // 派活/返工这一拍缺事实就不发：执行官看不到目标、契约版本或工作范围时只能猜。
    // 放在写任何“正在派发”的消息和状态之前，别让房间先宣布一次不会发生的派工。
    // 重试不是退回：没有 NCR 也照样能开工，按派发的事实检查。
    const factsKind = rework && !retry ? 'rework' : 'dispatch'
    const factsProblems = assignees
      .map(worker => missingTurnFactsOf(factsKind, {
        package: taskFor(worker),
        stageIndex: index,
        messages,
        room,
      }))
      .filter(result => result.missing.length > 0)
    if (factsProblems.length > 0) {
      const missing = [...new Set(factsProblems.flatMap(item => item.missing))]
      holdForMissingFacts({ store, roomId, kind: factsKind, stage: index, missing, prefix: '这一步' })
      return
    }
    const parentAssignment = rework ? latestDispatchAssignment(store, roomId, index) : null
    // 重做的“这一拍”＝最近一条重做消息；平台自己的重派没有那条消息，
    // 就由调用方指认是哪一次重试（beat）。两边都没有时按“同一件事”去重，
    // 而上一拍的交接已经失败，handoff 会给新的一拍生成新的 id，不会被吞掉。
    const latestReworkId = rework ? reworkBeatOf(store, roomId, index) : ''
    const reworkMessageId = rework
      ? (typeof beat?.message === 'string' && beat.message !== '' ? beat.message : latestReworkId)
      : ''
    // 后一拍已经存在时，旧拍的排队动作不能在群里再把执行官叫一次。
    if (rework && typeof beat?.message === 'string' && beat.message !== '' &&
      latestReworkId !== '' && latestReworkId !== beat.message) {
      store.appendEvent?.(roomId, 'dispatch.stale', {
        stage: index,
        beat: beat.message,
        latest: latestReworkId,
      })
      return
    }
    const handoffBeat = reworkMessageId !== '' ? { message: reworkMessageId } : beat
    // 投影只 @ 一次：同一拍（同一条重做消息 / 同一次重试）重放时不再刷屏。
    const beatKey = reworkMessageId !== '' ? reworkMessageId : (beat === null ? '' : JSON.stringify(beat))
    if (dispatch.mergeFallback !== null) {
      store.appendMessage(roomId, {
        kind: 'system',
        text: `这个安排方式要求 ${dispatch.mergeFallback.requested} 位执行官同时开工；这个文件夹不能合并改动，先交给 ${memberDisplayName(room, dispatch.mergeFallback.kept)}。`,
      })
    }
    if (dispatch.note !== '') store.appendMessage(roomId, { kind: 'system', text: dispatch.note })
    const promptFor = worker => studioWorkerPrompt({
      room,
      messages,
      memberId: worker,
      stage,
      workPackage: targetsByMember.get(worker).workPackage,
      task: taskFor(worker),
      index,
      rework,
      note,
      source,
      readOnly,
      workspace: {
        candidate: workspaceCaps.candidate === true,
        parallel,
        isolation: workspaceCaps.isolation,
      },
      port: room.ports?.[worker],
      environment: room.workspaceEnv?.[worker],
    })
    const from = leadMemberOf(room)?.id ?? 'you'
    // 换人先落卡：投递失败、规划师先开口，都要让人看见这一棒交给了谁。
    // 同一拍（同一条重做消息 / 同一次重试）只投影一次，重试不会刷屏。
    appendHandoffProjection({
      store,
      roomId,
      room,
      from,
      targets: assignees,
      message: to => handoffCopy(to, parallel),
      meta: {
        stage: index,
        reason: rework ? 'rework' : retry ? 'retry' : 'dispatch',
        dedupeKey: `dispatch:${room.activeRoundId ?? room.workRound?.id ?? ''}:${index}:${assignees.join(',')}:${beatKey || 'dispatch'}`,
      },
    })
    // 规划师旁白是可选解释：稍后再叫它，不能挡在执行官开工前面。
    // 基座同一群聊一次只跑一个回合；先叫规划师会让执行官的投递拿到 409，
    // 队列重试又再叫规划师，形成“投递失败 → 唤醒规划师 → 投递更忙”的循环。
    const narrate = () => {
      try {
        // 只有人带着新决定重做时才让规划师补一句；验收员退回理由已经随交接发出，
        // 平台自己的重派也没有新决定可补——问一句只会多一回合，还可能和执行官抢群聊。
        // 同一条重做消息只叫规划师说一次：队列重试、拆包重派不能反复唤醒它。
        const wantsNarration = typeof askPlanner === 'function' && plannerNarrationWanted({ rework, note, room, source })
        const narrationClaimed = !wantsNarration ? false : reworkMessageId === '' ||
          typeof store.appendEvent !== 'function' ||
          store.appendEvent(roomId, 'narration.requested', { stage: index, source }, {
            idempotencyKey: `narration:${roomId}:${reworkMessageId}`,
          }) !== null
        if (wantsNarration && narrationClaimed) {
          const assigneeNames = assignees.map(id => memberDisplayName(room, id)).join('、')
          const history = historyBriefOf({ store, room, query: stage?.title ?? room.goal, before: Date.now() })
          if (history.messageIds.length > 0) {
            store.appendEvent(roomId, 'history.brief', { stage: index, messageIds: history.messageIds })
          }
          const planPrompt = [
            `第 ${stepNumber} 步「${stepTitleOf(sanitizeUntrusted(stage.title, 120))}」要交给${assigneeNames}。`,
            `房间目标（原文，不要改写）：${sanitizeUntrusted(room.goal, 2000)}`,
            `这一步的交付物：${sanitizeUntrusted(stage.deliverable ?? room.goal ?? '', 500)}`,
            rework && note !== ''
              ? `${source === 'verifier' ? '验收员退回理由' : `${humanLabelOf()}补充`}（原文，必须保留）：${sanitizeUntrusted(note, 2000)}`
              : '',
            parallel
              ? '在群里只用一句话说清这步怎么做；不要复述对齐内容或交付物；交接由系统投递，不写名字或 @；系统会把完整任务分别送进执行官各自的工作副本。'
              : '在群里只用一句话说清这步怎么做；不要复述对齐内容或交付物；交接由系统投递，不写名字或 @；系统会把完整任务送进执行官手里。',
            '派发时保留目标里的硬要求：文件名、路径、内容、行数、格式和范围；不要改写成更宽松的说法。',
            '不要写自己的名字，不要分点、小标题或第二段。',
            history.text,
          ].filter(Boolean).join('\n')
          // 只叫它说一句，不等它开口：交接里已经有这一步做什么和退回理由。
          // 旁白允许丢：成员忙就记一条事实，不再往房间里塞一条“没开口”的系统消息。
          void Promise.resolve(askPlanner(planPrompt)).catch(error => {
            if (isBaseBusy(error)) {
              store.appendEvent?.(roomId, 'narration.skipped', { stage: index, reason: 'busy' })
              return
            }
            systemNotice({ store, roomId, text: '规划师没有开口；这一步先按交接里的说明继续。', error, show: false })
          })
        }
      } catch (error) {
        systemNotice({ store, roomId, text: '规划师旁白没能发出；交接照常继续。', error, show: false })
      }
    }

    // 执行官的工作副本里也放一份门禁上下文：交回时 gate 会按契约例子先自查，
    // 在还拿着代码的时候就能把输出改对，而不是等复核判红、再把活推回规划师。
    // 上下文必须在交接写完之后、真正送出之前落盘：claim id 就是这一拍交接的 id。
    const writeContext = async (worker, assignment) => {
      const memberPath = room.worktrees?.[worker]
      if (typeof memberPath !== 'string' || memberPath === '') {
        store.appendEvent(roomId, 'dispatch.context_unwritten', {
          stage: index,
          memberId: worker,
          assignmentId: assignment.id,
          reason: 'no_workspace',
        })
        throw new Error(`gate context could not be written for ${worker}: no workspace`)
      }
      // 门禁的基座地址和渲染器副本每回合重写：不同步能力事实和 .lodge/env 就会各说各话。
      if (typeof memberEnv === 'function') {
        try {
          await memberEnv({ room: { id: roomId }, memberId: worker, path: memberPath, port: room.ports?.[worker] })
        } catch (error) {
          store.appendEvent(roomId, 'dispatch.env_unwritten', {
            stage: index,
            memberId: worker,
            assignmentId: assignment.id,
            reason: String(error?.message ?? error),
          })
        }
      }
      const claim = {
        files: allowedFilesFor({ room, stage, memberId: worker, root: memberPath }) ?? [],
        outcomes: focusFor(worker) ?? targetsByMember.get(worker)?.clauseIds ?? [],
        dispatchId: assignment.id,
      }
      const task = taskFor(worker)
      if (!writeGateContext({
        path: memberPath,
        room,
        stageIndex: index,
        claim,
        task,
      })) {
        store.appendEvent(roomId, 'dispatch.context_unwritten', {
          stage: index,
          memberId: worker,
          assignmentId: assignment.id,
        })
        throw new Error(`gate context could not be written for ${worker}`)
      }
    }

    if (!parallel) {
      const worker = assignees[0]
      const workerFocus = focusFor(worker)
      await handoffTrigger({
        room,
        stage,
        index,
        from,
        to: worker,
        reason: rework ? 'rework' : 'dispatch',
        prompt: promptFor(worker),
        rework,
        parentAssignmentId: parentAssignment?.id ?? null,
        beat: handoffBeat,
        task: taskFor(worker),
        context: {
          clauseIds: workerFocus ?? targetsByMember.get(worker).clauseIds,
          ...(workerFocus === null ? {} : { focusClauseIds: workerFocus }),
          obligationId: obligationIds.get(worker) ?? null,
        },
        beforeSend: assignment => writeContext(worker, assignment),
      })
      // 派活送出即开始等待：预期事件是这位执行官交回的结果。
      openWait({ store, roomId, kind: WAIT_KIND.dispatch, stage: index, owner: worker })
      // 执行官已经开工，再叫规划师补一句；它忙就丢旁白，不挡这一拍。
      narrate()
      return
    }

    applyRoundEvents({
      store,
      roomId,
      events: [
        { type: 'merge.resolved', payload: { stage: index, keepBlocked: true } },
        { type: 'stage.dispatch', payload: { stage: index, workers: assignees, orchestration: dispatch.strategy } },
      ],
    })

    // 重做回到这一步的起点：房间的集成分支也退回去，上一轮被退回的合并不能留在交付里。
    if (rework && typeof stageBase === 'string' && stageBase !== '' && workspaceCaps.isolation === 'worktree' &&
      typeof room.repoPath === 'string' && room.repoPath !== '') {
      try {
        workspaceOf(room).resetMemberWorktree?.({ path: room.repoPath, ref: stageBase, source: room.sourceRepo })
      } catch (error) {
        systemNotice({ store, roomId, text: '房间的集成分支没能退回这一步的起点；待处理。', error })
      }
    }

    // 每个成员从这一阶段的起点开始；重做时不能带着上一轮被退回的改动。
    if (typeof stageBase === 'string' && stageBase !== '') {
      for (const worker of assignees) {
        const path = room.worktrees?.[worker]
        if (typeof path !== 'string' || path === '') continue
        try {
          workspaceOf(room).resetMemberWorktree?.({ path, ref: stageBase, source: room.sourceRepo })
        } catch (error) {
          systemNotice({ store, roomId, text: `${memberDisplayName(room, worker)} 的工作副本没能对齐；待处理。`, error })
        }
      }
    }

    // 并行派发逐个送进成员自己的工作副本；群里的 @ 只是投影，不能靠它唤醒，
    // 否则基座会让所有成员在同一个房间目录里干活，后写的直接覆盖先写的。
    const settled = await Promise.allSettled(assignees.map(worker => {
      const workerFocus = focusFor(worker)
      return handoffTrigger({
        room,
        stage,
        index,
        from,
        to: worker,
        reason: rework ? 'rework' : 'dispatch',
        prompt: promptFor(worker),
        rework,
        parentAssignmentId: parentAssignment?.id ?? null,
        beat: handoffBeat,
        task: taskFor(worker),
        context: {
          base: stageBase,
          parallel: true,
          clauseIds: workerFocus ?? targetsByMember.get(worker).clauseIds,
          ...(workerFocus === null ? {} : { focusClauseIds: workerFocus }),
          obligationId: obligationIds.get(worker) ?? null,
        },
        privateRoom: true,
        beforeSend: assignment => writeContext(worker, assignment),
      })
    }))
    // 只 @ 真正收到任务的人：先送，再投影。
    const delivered = assignees.filter((worker, at) => settled[at].status === 'fulfilled')
    for (const worker of delivered) {
      openWait({ store, roomId, kind: WAIT_KIND.dispatch, stage: index, owner: worker })
    }
    if (delivered.length > 0) narrate()
    const failed = settled
      .map((result, at) => (result.status === 'rejected' ? assignees[at] : null))
      .filter(Boolean)
    if (failed.length > 0) {
      store.appendEvent(roomId, 'stage.dispatch_failed', { stage: index, workers: failed })
      store.appendMessage(roomId, {
        kind: 'system',
        text: `${failed.map(worker => memberDisplayName(room, worker)).join('、')} 没能开工；其余成员继续，失败的分支会重试。`,
      })
      // 并行派发里只补失败的分支：已经开工的不能因为兄弟失败再被叫一次。
      if (typeof queueWork === 'function') {
        const current = store.readRoom(roomId) ?? room
        const roundId = current?.workRound?.id ?? current?.activeRoundId ?? null
        void Promise.resolve(queueWork({
          stageIndex: index,
          rework,
          note,
          source,
          actor: 'platform',
          only: failed,
          // 失败分支重派保持这次的返工范围；重派时按成员自己的包再取一次交集。
          ...(focus === null ? {} : { focusClauseIds: focus }),
          beat: handoffBeat,
          dedupeKey: `studio.dispatch:${roundId ?? ''}:${index}:failed:${beatKey || failed.join(',')}`,
        })).then(queued => {
          if (queued !== true) {
            store.appendMessage(roomId, {
              kind: 'system',
              text: `${failed.map(worker => memberDisplayName(room, worker)).join('、')} 的分支没能重新排队；稍后再试。`,
            })
          }
        }).catch(error => {
          systemNotice({ store, roomId, text: '失败分支没能重新排队；待处理。', error })
        })
      }
      const dispatch = dispatchOf(store, roomId, index)
      if (dispatch !== null && dispatch.pending.length === 0) {
        const remaining = dispatch.workers.filter(id => !failed.includes(id))
        if (remaining.length === 0) {
          store.appendMessage(roomId, { kind: 'system', text: '这一步没有成员能开工；待处理。' })
        } else {
          void enqueue(() => integrate({ stageIndex: index, workers: remaining, base: dispatch.base, failed, turnId: '' }))
        }
      }
    }
  }

  return { startStage }
}
