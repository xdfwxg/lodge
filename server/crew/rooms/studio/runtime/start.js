import { markBlocked } from './blocked-write.js'
import { taskPackageOf } from '../../../task-package.js'
import { recordTaskPackage } from '../../../task-package-manifest.js'
import { readAcceptanceSuite } from './suite.js'
import { runSuiteChecks } from './suite-run.js'
import { INTERNAL_PROMPT_MARKER } from '../../../internal-prompts.js'
import { alignmentPrompt, directPrompt } from '../../create/prompts.js'
import { memberDisplayName } from '../../../members/labels.js'
import { sanitizeUntrusted } from '../../../../../shared/untrusted-text.js'
import { stepNumberAt } from '../../../../../shared/step-label.js'
import { appendHandoffProjection } from '../runtime/projection.js'
import { handoffText } from '../runtime/handoff-text.js'
import { historyBriefOf } from '../delivery/history-brief.js'
import { decideStart } from '../plan/start-decision.js'
import { systemNotice } from '../../../notices.js'
import { COMMAND_BY } from '../../../../../shared/studio-commands.js'
import { BLOCKED_REASON } from '../../../../../shared/states.js'
import { roundGateOf } from '../round-gate.js'
import { queueStudioEffect } from '../effects/queue.js'
import { COMMAND_SOURCE, dispatchCommandOf } from '../command.js'
import { factsAskTextOf, missingFactsLabelOf, missingTurnFactsOf, ownerOfMissingFacts } from '../plan/turn-facts.js'

// 工作室建房后的第一次派发：先对齐，或直接交给主成员/执行官。
export const startInitialStage = async ({
  store,
  live,
  room,
  plan,
  align,
  workers,
  lead,
  worker,
  roster,
  goal,
  engines = [],
  continued = false,
}) => {
  // 建房记录里的阶段状态可能还是旧的；以落库后的房间为准再决定从哪一步开始。
  room = store.readRoom(room.id) ?? room
  const decision = decideStart({ room, plan, align, workers, lead, worker })
  if (decision.action === 'start-stage') {
    // 建房后的第一次派发也过门；没有轮次快照的房间用 room.state 兜底。
    const gate = roundGateOf({
      room,
      action: 'dispatch',
      by: COMMAND_BY.SYSTEM,
      stageIndex: decision.stageIndex,
    })
    if (gate.ok !== true) {
      systemNotice({ store, roomId: room.id, text: `第一次派发没有开始：${gate.text}` })
      return room
    }
    try {
      const roundId = room.workRound?.id ?? room.activeRoundId ?? null
      const queued = await queueStudioEffect({
        store,
        live,
        roomId: room.id,
        roundId,
        kind: 'studio.dispatch',
        payload: dispatchCommandOf({ stageIndex: decision.stageIndex, source: COMMAND_SOURCE.PLATFORM }),
        dedupeKey: `studio.dispatch:${roundId ?? ''}:${decision.stageIndex}:initial`,
        fallback: () => live.startStage(room, decision.stageIndex),
      })
      if (queued.handled !== true && queued.queued !== true) {
        throw new Error('第一次派发没有进入队列')
      }
    } catch (error) {
      // 方案已经在库里，只差这一次派发：标成“组队没能开始”，用户说一句就能把同一阶段接回来。
      markBlocked({
        store,
        roomId: room.id,
        stage: decision.stageIndex,
        reason: BLOCKED_REASON.setup,
        preserve: [BLOCKED_REASON.setup],
      })
      throw error
    }
    return room
  }
  if (decision.action === 'none') return room
  {
    const targetMemberId = decision.targetMemberId
    align = decision.align
    // 项目套件先跑一遍：规划师看到的是这些检查在当前版本上的真实结果，不是一张清单。
    let savedChecks = []
    if (align) {
      const suite = readAcceptanceSuite(room.defaultProjectId ?? room.projectId)
      savedChecks = suite.length === 0 ? [] : await runSuiteChecks({ room, suite })
    }
    // 开口前先看一眼这间房里的旧决策和旧结论；只读、同房间、按本轮话检索。
    // 同一目标的又一轮（承诺 / “继续”）也带上，接着上一轮的结果做，而不是从头猜。
    const history = align || continued
      ? historyBriefOf({
        store,
        room,
        query: goal,
        before: room.workRound?.startedAt ?? Date.now(),
      })
      : { text: '', messageIds: [] }
    // 三份提示词都从同一份任务包渲染：规划师需要的引擎、已验证检查和历史也只是包的字段。
    const task = taskPackageOf({
      room,
      messages: store.readMessages(room.id),
      memberId: targetMemberId,
      stageIndex: decision.stageIndex,
      engines,
      checks: savedChecks,
      historyNotes: history.text,
    })
    const planFacts = missingTurnFactsOf('plan', {
      package: task,
      stageIndex: decision.stageIndex,
      room,
    })
    if (planFacts.missing.length > 0) {
      store.appendEvent(room.id, 'turn.facts_missing', {
        kind: 'plan',
        stage: decision.stageIndex,
        missing: planFacts.missing,
        owner: ownerOfMissingFacts(planFacts.missing),
      })
      systemNotice({
        store,
        roomId: room.id,
        text: `规划师这一拍缺事实，先不开始：${missingFactsLabelOf(planFacts.missing)}。${factsAskTextOf(ownerOfMissingFacts(planFacts.missing))}`,
      })
      return room
    }
    const opening = align
      ? alignmentPrompt(task)
      : directPrompt(task, roster.length === 1)
    // 规划师第一次开口前也留下这份内容快照；之后同一份包不会重写。
    recordTaskPackage({ store, roomId: room.id, task })
    const sent = await live.sendToMember(
      room.id,
      targetMemberId,
      `${opening}\n${INTERNAL_PROMPT_MARKER}`,
      { intent: decision.intent, from: 'Lodge', task },
    )
    // 直接派发也要有群里的一条 @：模型只写名字、不写 @，系统的投影不能省。
    // 这条 @ 是领队说的话，按成员消息渲染，不做居中小字。
    const stageIndex = decision.stageIndex
    if (history.messageIds.length > 0) {
      store.appendEvent(room.id, 'history.brief', { stage: stageIndex, messageIds: history.messageIds })
    }
    const stageTitle = sanitizeUntrusted(room.stages?.[stageIndex]?.title ?? room.goal, 120)
    const senderId = align ? 'lodge' : (lead?.id ?? 'lodge')
    // 对齐回合没有下一棒，不投影；直接派发才有一条系统交接。
    if (!align) {
      appendHandoffProjection({
        store,
        roomId: room.id,
        room,
        from: senderId,
        targets: [targetMemberId],
        message: to => handoffText.dispatch({ names: to.map(id => memberDisplayName(room, id)).join('、@'), stage: stepNumberAt(room.stages, stageIndex) ?? stageIndex + 1, title: stageTitle }),
        meta: {
          stage: stageIndex,
          reason: 'dispatch',
          dedupeKey: `start:${room.activeRoundId ?? room.workRound?.id ?? ''}:${stageIndex}:${targetMemberId}`,
        },
      })
    }
    if (sent.messageId !== null) {
      // 隐藏名单是房间级的（聊天室也写房间）：写进轮次视图读不到，内部提示会出现在时间线里。
      const updated = store.updateRoom(room.id, current => {
        current.hiddenBaseMessages = [...(current.hiddenBaseMessages ?? []), sent.messageId].slice(-50)
        return { events: [] }
      })
      if (updated !== null) room = updated
    }
  }
  return room
}
