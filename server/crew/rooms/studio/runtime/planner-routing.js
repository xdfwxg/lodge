import { createHash } from 'node:crypto'
import { memberDisplayName } from '../../../members/labels.js'
import { INTERNAL_PROMPT_MARKER } from '../../../internal-prompts.js'
import { sanitizeUntrusted } from '../../../../../shared/untrusted-text.js'
import { stepNumberAt } from '../../../../../shared/step-label.js'
import { appendHandoffProjection } from './projection.js'
import { handoffText } from './handoff-text.js'
import {
  activeDispatchAssignments as activeDispatch,
  closeAssignment,
  latestDispatchAssignment,
} from '../../../assignments.js'
import { leadMemberOf, workerIds } from '../../../room-members.js'
import { closeDecisionHandoff } from './planner-turn.js'
import { systemNotice } from '../../../notices.js'
import { deliverSystem } from '../../../system-delivery.js'
import { isBaseBusy } from '../../../base-busy.js'
import { PLANNER_DECISION_KIND } from '../../../../../shared/states.js'
import { COMMAND_BY } from '../../../../../shared/studio-commands.js'
import { roundGateOf } from '../round-gate.js'
import { decidePlannerTurn, missingPlannerDecision } from '../plan/planner-decision.js'
import { applyRoundEvents } from '../../../rounds/command.js'

export const createPlannerRouting = ({ store, roomId, sendToMember, handoff, plannerNudges, expireCards = null, queueWork = null, reworkStage = null }) => {
  // 退回后规划师的第一行是决定；转交由系统投递，模型写不写 @ 都不影响下一棒。
  const routePlannerDecision = (room, stageIndex, turn, calls = []) => {
    const messages = store.readMessages(roomId)
    const decision = decidePlannerTurn({ room, stageIndex, turn, calls, messages, nudged: plannerNudges })
    if (decision.action === 'ignore') return false
    const lead = decision.lead
    const verdictId = decision.verdictId
    const nudgeKey = decision.nudgeKey
    const settleMissing = () => {
      const current = store.readRoom(roomId)
      if (current === null || current.lastPlannerDecision?.verdictId === verdictId) return
      const missing = missingPlannerDecision({ stageIndex, lead, verdictId })
      applyRoundEvents({
        store,
        roomId,
        events: [{
          type: 'planner.decided',
          payload: {
            decision: {
              stage: stageIndex,
              verdictId,
              kind: PLANNER_DECISION_KIND.human,
              judgment: missing,
              at: Date.now(),
            },
          },
        }],
      })
      for (const item of activeDispatch(store, roomId, stageIndex)) {
        closeAssignment(store, item.id, 'rejected')
      }
      store.appendEvent(roomId, 'handoff.human', {
        stage: stageIndex,
        from: lead ?? null,
        reason: 'planner-missing',
        actionRequired: missing.actionRequired,
      })
      systemNotice({ store, roomId, text: '规划师没有提交决定，已把这一步交给你处理。', show: true })
    }
    // 没有工具提交、首行也不是「返工/交给人」：先催它只提交决定，不猜。
    // 催办送出去就记一条派工预期；下一次回合采集仍没有决定就收口给人，
    // 一直没起回合则由监督面在派工没有回合时停住，房间不再自己计时。
    if (decision.action === 'nudge' || decision.action === 'missing') {
      // 催没催过已经在 decidePlannerTurn 里用同一份集合判过；这里只执行催办。
      if (decision.action === 'missing') {
        settleMissing()
        return true
      }
      plannerNudges.add(nudgeKey)
      if (typeof lead !== 'string' || lead === '' || typeof sendToMember !== 'function') {
        settleMissing()
        return true
      }
      void deliverSystem({
        store,
        roomId,
        memberId: lead,
        text: [
          '你这一回合没有提交决定。现在只做一件事：调用 lodge_gate_submit_decision 提交「返工」或「交给人」；',
          '工具确实不可用时只回复一行「返工」或「交给人」。不要继续调研，也不要改文件。',
          INTERNAL_PROMPT_MARKER,
        ].join('\n'),
        options: {
          intent: 'decision',
          from: '验收流程',
          sendId: `n-${createHash('sha1').update(nudgeKey).digest('hex').slice(0, 32)}`,
        },
        label: '提交决定提醒',
        send: (memberId, text, options) => sendToMember(memberId, text, options),
      }).catch(error => {
        systemNotice({ store, roomId, text: '没能再叫规划师提交决定；稍后会把这一步交给你。', error })
      })
      return true
    }
    const judgment = decision.judgment
    // 规划师的决定也是一条命令：房间不在跑时不要把它落成返工/交给人。
    const gate = roundGateOf({
      room: store.readRoom(roomId) ?? room,
      action: 'planner.decide',
      by: COMMAND_BY.LEAD,
    })
    if (gate.ok !== true) {
      systemNotice({ store, roomId, text: `规划师的决定没有生效：${gate.text}` })
      return true
    }
    applyRoundEvents({
      store,
      roomId,
      events: [{
        type: 'planner.decided',
        payload: { decision: { stage: stageIndex, verdictId, kind: judgment.decision, judgment, at: Date.now() } },
      }],
    })
    // 这次答复用掉了派给规划师的那份交接：不结掉，界面会一直以为平台手上还有活。
    closeDecisionHandoff({
      store,
      roomId,
      stageIndex,
      memberId: lead ?? '',
      turnId: turn?.turnId ?? null,
    })
    // 合并冲突要人拍板；规划师自动返工会把冲突清掉，等于替人做了决定。
    if (room.mergeConflict?.stage === stageIndex) return true
    const stage = room.stages?.[stageIndex]
    if (judgment.rejectTo !== 'worker') {
      // 交给人是这一步的当前收口：执行交接不再挂着，等人的决定。
      for (const item of activeDispatch(store, roomId, stageIndex)) {
        closeAssignment(store, item.id, 'rejected')
      }
      store.appendEvent(roomId, 'handoff.human', {
        stage: stageIndex,
        from: leadMemberOf(room)?.id ?? null,
        reason: judgment.reason,
        actionRequired: judgment.actionRequired,
      })
      return true
    }
    // 并行阶段的重做要送进每一位执行官的工作副本；只叫一个人会把另一条分支留在旧结果上。
    const assignees = (Array.isArray(stage?.assignees) ? stage.assignees : [])
      .filter(id => workerIds(room).includes(id))
    const targets = assignees.length > 0 ? assignees : workerIds(room)
    if (targets.length === 0) {
      store.appendEvent(roomId, 'handoff.human', {
        stage: stageIndex,
        from: leadMemberOf(room)?.id ?? null,
        reason: 'no-executor',
        actionRequired: '这一步没有执行官；请补人或由你接手。',
      })
      store.appendMessage(roomId, { kind: 'system', text: '这一步没有执行官，规划师没法把重做交出去。' })
      return true
    }
    const parents = new Map()
    for (const target of targets) {
      const parent = latestDispatchAssignment(store, roomId, stageIndex, target)
      parents.set(target, parent)
      if (parent !== null) closeAssignment(store, parent.id, 'failed')
    }
    const parallel = targets.length > 1
    const note = judgment.reason
    const leadId = leadMemberOf(room)?.id ?? 'lodge'
    const reworkNote = store.appendMessage(roomId, {
      kind: 'rework',
      authorId: 'system',
      text: '验收退回，规划师安排重做。',
      meta: { stage: stageIndex, source: 'planner', note, verdictId, judgment },
    })
    if (typeof expireCards === 'function') expireCards()
    // 规划师决定的重做也只走一个派发口：持久效果，队列当场跑一次，忙就留队。
    // 直接 starter/handoff 只保留给没有队列的测试回退。
    if (typeof queueWork === 'function') {
      const roundId = (store.readRoom(roomId) ?? room)?.workRound?.id ?? room?.workRound?.id ?? null
      void Promise.resolve(queueWork({
        stageIndex,
        rework: true,
        note,
        source: 'planner',
        actor: 'planner',
        only: targets,
        beat: reworkNote?.id ? { message: reworkNote.id } : null,
        dedupeKey: `studio.dispatch:${roundId ?? ''}:${stageIndex}:rework-planner:${reworkNote?.id ?? verdictId}`,
      })).then(queued => {
        if (queued !== true) {
          store.appendMessage(roomId, { kind: 'system', text: '重做交给执行官时后台还忙着；已经排队，空出来再继续。' })
        }
      }).catch(err => {
        systemNotice({ store, roomId, text: '重做没能交给执行官；待处理。', error: err })
      })
      return true
    }
    if (typeof reworkStage === 'function') {
      void Promise.resolve(reworkStage(store.readRoom(roomId) ?? room, stageIndex, {
        rework: true,
        note,
        source: 'planner',
        only: targets,
        beat: reworkNote?.id ? { message: reworkNote.id } : { verdict: String(verdictId) },
      })).catch(error => {
        systemNotice({ store, roomId, text: '重做没能交给执行官；待处理。', error })
      })
      return true
    }
    // 换人先落卡：投递失败也要让人看见规划师把重做交给了谁。
    appendHandoffProjection({
      store,
      roomId,
      room,
      from: leadId,
      targets,
      message: to => handoffText.rework({ names: to.map(target => memberDisplayName(room, target)).join('、@'), stage: stepNumberAt(room.stages, stageIndex) ?? stageIndex + 1 }),
      meta: {
        stage: stageIndex,
        reason: 'rework',
        dedupeKey: `rework:${stageIndex}:${reworkNote?.id ?? verdictId}:${targets.join(',')}`,
      },
    })
    const sent = targets.map(target => {
      const name = memberDisplayName(room, target)
      return handoff.trigger({
        room,
        stage,
        index: stageIndex,
        from: leadId,
        to: target,
        reason: 'rework',
        prompt: `${sanitizeUntrusted(note, 2000)}\n${INTERNAL_PROMPT_MARKER}`,
        ...(parallel ? { privateRoom: true } : {}),
        rework: true,
        parentAssignmentId: parents.get(target)?.id ?? null,
        beat: reworkNote?.id ? { message: reworkNote.id } : { verdict: String(verdictId) },
      }).catch(error => {
        // 基座群聊正忙是暂时状态：交给持久队列，等它空出来再派，不记成“重做失败”。
        if (isBaseBusy(error) && typeof queueWork === 'function') {
          const roundId = (store.readRoom(roomId) ?? room)?.workRound?.id ?? room?.workRound?.id ?? null
          void Promise.resolve(queueWork({
            stageIndex,
            rework: true,
            note,
            source: 'planner',
            actor: 'planner',
            only: [target],
            beat: reworkNote?.id ? { message: reworkNote.id } : null,
            dedupeKey: `studio.dispatch:${roundId ?? ''}:${stageIndex}:rework-planner:${reworkNote?.id ?? verdictId}:${target}`,
          })).then(queued => {
            if (queued !== true) {
              store.appendMessage(roomId, { kind: 'system', text: `重做交给${name}时后台还忙着；已经排队，空出来再继续。` })
            }
          }).catch(err => {
            systemNotice({ store, roomId, text: `重做没能交给${name}；待处理。`, error: err })
          })
          return
        }
        systemNotice({ store, roomId, text: `重做没能交给${name}；待处理。`, error })
      })
    })
    void Promise.allSettled(sent)
    return true
  }

  return routePlannerDecision
}
