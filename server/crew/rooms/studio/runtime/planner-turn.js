import { applyRoundChange } from '../../../rounds/command.js'
// 规划师（lead）这一侧的房间动作：停下/接回/退回、提交方案、换模型、提出问题、
// 首次组队的催问、目标对齐自动通过、验收通过后的系统收口。
// 只回答一件事：这个回合被它处理掉了吗？其余情况交回编排继续。
import { INTERNAL_PROMPT_MARKER } from '../../../internal-prompts.js'
import { roundGateOf } from '../round-gate.js'
import { COMMAND_BY } from '../../../../../shared/studio-commands.js'
import { memberDisplayName } from '../../../members/labels.js'
import { STAGE_STATE } from '../../../../../shared/states.js'
import { isOpenAssignment, markSubmitted } from '../../../assignments.js'
import { systemNotice } from '../../../notices.js'
import { deliverSystem } from '../../../system-delivery.js'
import { deliverableStageIndex } from './turn-utils.js'
import { reworkPendingOf } from '../plan/rework-pending.js'
import { leadMemberOf } from '../../../room-members.js'
import {
  decideAlignAutoConfirm,
  decideBootstrap,
  decideControlAction,
  decideExampleRequestion,
  decidePlannerIntent,
  decideSignoffAutoConfirm,
} from '../plan/planner-command-decision.js'

// 规划师把这一回合用掉了：派给它的那份答复交接也就结束了。
// 不结掉的话，界面会一直以为“平台手上还有活”，这一步停住也不亮卡（真房：例子没对上停了 18 分钟）。
export const closeDecisionHandoff = ({ store, roomId, stageIndex, memberId, turnId }) => {
  const pending = (store.readAssignments(roomId, { stage: stageIndex, limit: 200 }) ?? [])
    .filter(item => (
      item.reason === 'decision' &&
      item.toMemberId === memberId &&
      isOpenAssignment(item)
    ))
    .at(-1)
  if (pending !== undefined) {
    markSubmitted(store, pending.id)
  }
}

// 例子没对上、规划师又问人要输出：这是平台已经递过的事实，不该停下来等人。
// 递一次提醒；同一份证据上第二次再问，才按原来的问题流程暂停。
const askedForExampleOutput = ({ store, roomId, stageIndex, sendToMember, lead }) => {
  const messages = store.readMessages(roomId) ?? []
  const decision = decideExampleRequestion({ messages, stageIndex })
  if (!decision.requestion) return false
  store.appendMessage(roomId, {
    kind: 'system',
    text: '规划师要的输出平台已经给过了；已经把那份例子再递给它一次。',
    meta: { kind: 'example_requestioned', stage: stageIndex },
  })
  const prompt = [
    '不要在群里问人要命令输出：例子的「期望 / 实际」平台已经原样给过你了，就是上面那条路由里的内容。',
    '只能选一条：实现没做到就 lodge_gate_submit_decision（decision 写 rework，说清怎么算做到）；例子写错了就 lodge_gate_amend_acceptance，把 expect 改成命令原样打印出来的字。',
    '不要再问人，也不要让执行官贴输出。',
    INTERNAL_PROMPT_MARKER,
  ].join('\n')
  if (typeof sendToMember === 'function' && typeof lead === 'string' && lead !== '') {
    void deliverSystem({
      store,
      roomId,
      memberId: lead,
      text: prompt,
      label: '验收要求提醒',
      send: (memberId, text, options) => sendToMember(memberId, text, options),
    }).catch(error => {
      systemNotice({ store, roomId, text: '提醒没有送到规划师；待处理。', error })
    })
  }
  return true
}

export const handlePlannerTurn = async (deps) => {
  const {
    store, roomId, emit, state, room, memberId, turn, turnId, calls, role, leadTurn,
    sendToMember, planNudges, resumeRound, adviseStop, rewindStage, applyPlan,
    setMembers, confirmStage, roundOpen, amendAcceptance,
  } = deps
  const leadId = deps.leadId
  const isLead = role === 'lead' && memberId !== null && memberId === leadMemberOf(room)?.id
  // 控制动作先于一切：停下、接回、退回的回合不再走自动确认和派活。
  const control = decideControlAction({
    leadTurn,
    calls,
    available: {
      resume: typeof resumeRound === 'function',
      stop: typeof adviseStop === 'function',
      rewind: typeof rewindStage === 'function',
    },
  })
  // 用户的意思是接着做：把停下的一轮接回来；之后的继续由服务层再叫醒一次。
  if (control.action === 'resume') {
    const gate = roundGateOf({ room, action: 'round.resume', by: COMMAND_BY.LEAD })
    if (gate.ok !== true) {
      systemNotice({ store, roomId, text: `这一轮现在不能继续：${gate.text}` })
      return
    }
    const result = resumeRound(roomId, control.request)
    if (result?.ok === true) {
      store.appendEvent(roomId, 'planner.resume', { roundId: result.body?.round?.id ?? null, turnId })
      emit?.('room', store.readRoom(roomId) ?? room)
      state.capturedTurns.add(turnId)
      state.recordTurn(true)
      return
    }
    systemNotice({ store, roomId, text: `继续没成功：${result?.error ?? '再试一次'}` })
  }
  // 规划师的 stop_round 只是建议：系统在安全点停，进行中的回合不打断。
  if (control.action === 'stop') {
    const gate = roundGateOf({ room, action: 'round.stop', by: COMMAND_BY.LEAD })
    if (gate.ok !== true) {
      systemNotice({ store, roomId, text: `这一轮现在不能停：${gate.text}` })
      return
    }
    const advice = adviseStop(control.request)
    if (advice?.deferred === true) {
      store.appendEvent(roomId, 'planner.stop_deferred', { reason: control.request.reason, turnId })
    }
    state.capturedTurns.add(turnId)
    state.recordTurn(true)
    return
  }
  if (control.action === 'rewind') {
    const result = rewindStage(roomId, control.request)
    if (result?.ok === true) {
      store.appendEvent(roomId, 'planner.rewind', { stage: control.request.stage, note: control.request.note, turnId })
      emit?.('room', store.readRoom(roomId) ?? room)
      state.capturedTurns.add(turnId)
      state.recordTurn(true)
      return
    }
    systemNotice({ store, roomId, text: `退回没成功：${result?.error ?? '再试一次'}` })
  }
  const activeIndex = (room?.stages ?? []).findIndex(stage => stage.state === STAGE_STATE.active)
  const intent = decidePlannerIntent({
    role,
    isLead,
    roundOpen,
    calls,
    amendAvailable: typeof amendAcceptance === 'function',
    planAvailable: typeof applyPlan === 'function',
    decisionContext: {
      id: `decision-${turnId}`,
      roomId,
      roundId: room.activeRoundId ?? null,
      stage: activeIndex >= 0 ? activeIndex : null,
      goal: room.goal ?? '',
      at: Number.isFinite(turn?.at) ? turn.at : Date.now(),
    },
  })
  // 轮次已经不在跑（停下或终态）：迟到的成员回合只记下来，不写证据、不推进。
  if (intent.action === 'closed') {
    state.capturedTurns.add(turnId)
    state.turns.delete(turnId)
    state.recordTurn(false)
    return
  }
  // 验收员指出覆盖缺口：规划师改契约里这一条的验收方式，平台按新标准重跑检查、重新复核。
  if (intent.action === 'amend') {
    const amendments = Array.isArray(intent.amendments) ? intent.amendments : []
    const amendErrors = Array.isArray(intent.amendErrors) ? intent.amendErrors : []
    state.capturedTurns.add(turnId)
    closeDecisionHandoff({
      store,
      roomId,
      stageIndex: room === null ? 0 : deliverableStageIndex(room),
      memberId,
      turnId,
    })
    if (amendments.length === 0) {
      store.appendMessage(roomId, { kind: 'system', text: `验收要求没改成：${amendErrors.join('；') || '再试一次'}。` })
      state.recordTurn(false)
      return
    }
    if (amendErrors.length > 0) {
      store.appendMessage(roomId, { kind: 'system', text: `有几条验收要求没改成：${amendErrors.join('；')}。` })
    }
    state.recordTurn(true)
    void Promise.resolve(amendAcceptance({ amendments })).then(result => {
      if (result?.ok === false) {
        const stageIndex = room === null ? 0 : deliverableStageIndex(room)
        const alreadyTried = store.readMessages(roomId).some(message => (
          message.meta?.amendFailed === true && (message.meta?.stage ?? 0) === stageIndex
        ))
        systemNotice({
          store,
          roomId,
          text: `验收要求没改成：${result.error ?? '再试一次'}`,
          meta: { amendFailed: true, stage: stageIndex },
        })
        // 契约没改成时这一回合已经用掉了；只为同一阶段重试一次，别让房间停在“已退回、没人接手”，
        // 也别让一个确定失败（错误的 outcomeId）无限重开——重试一次后交给人/下一次事件。
        if (
          !alreadyTried &&
          roundOpen !== false &&
          typeof sendToMember === 'function' &&
          typeof memberId === 'string' &&
          memberId !== ''
        ) {
          void deliverSystem({
            store,
            roomId,
            memberId,
            text: [
              `验收要求没改成：${result.error ?? '再试一次'}。`,
              '用契约里现有的 outcomeId 重新提交 lodge_gate_amend_acceptance；改不了就 lodge_gate_submit_decision 说清为什么。',
              INTERNAL_PROMPT_MARKER,
            ].join('\n'),
            options: { intent: 'decision', from: '验收流程' },
            label: '验收要求修改提醒',
            send: (target, text, options) => sendToMember(target, text, options),
          }).catch(error => {
            systemNotice({ store, roomId, text: '修改提醒没有送到规划师；待处理。', error })
          })
        }
      }
    }).catch(error => {
      systemNotice({ store, roomId, text: '验收要求没改成；待处理。', error })
    })
    return
  }
  // 规划师交了方案和队伍：平台校验并开通成员，然后由它接上第一步。
  if (intent.action === 'plan') {
    // 重做在跑时方案不能改：先让执行官交回，别让规划师反复重交一份已被拒绝的方案。
    if (reworkPendingOf({
      messages: store.readMessages(roomId),
      stageIndex: room === null ? 0 : deliverableStageIndex(room),
    })) {
      state.capturedTurns.add(turnId)
      systemNotice({ store, roomId, text: '重做在跑，先让它交回；方案等它回来再改。' })
      return
    }
    state.capturedTurns.add(turnId)
    state.recordTurn(true)
    // 补交上方案：上一次“没提交队伍 / 组队没开始”停下的标记到此为止。
    if (['plan', 'setup'].includes(store.readRoom(roomId)?.blocked?.reason)) {
      const cleared = applyRoundChange(store, roomId, current => {
        if (!['plan', 'setup'].includes(current.blocked?.reason)) return null
        current.blocked = null
        return { events: [] }
      })
      if (cleared !== null) emit?.('room', cleared)
    }
    void Promise.resolve(applyPlan(roomId, intent.proposal)).catch(error => {
      systemNotice({ store, roomId, text: '组队没能开始；待处理。', error })
      // 方案没落地就没有人会动：如实停成“等人再试”，别让房间挂着“进行中”。
      // 但方案落地期间轮次可能已经结束（人停了、房归档了）：这时没有要停的步骤，
      // 写轮次会被守卫拒绝。这是竞态，不是编程错误；收尾写失败不能让整个服务退出。
      let stuck = null
      try {
        stuck = applyRoundChange(store, roomId, current => {
          const index = Array.isArray(current.stages)
            ? current.stages.findIndex(stage => stage.state === STAGE_STATE.active)
            : -1
          if (index < 0 || current.blocked?.reason === 'setup') return null
          current.blocked = { stage: index, reason: 'setup', at: Date.now() }
          return { events: [{ type: 'stage.blocked', payload: { stage: index, reason: 'setup' } }] }
        })
      } catch {
        stuck = null
      }
      if (stuck !== null) emit?.('room', stuck)
    })
    return
  }
  // 规划师遇到真正的分叉：存一张决策卡，暂停派活，等用户选。
  if (intent.action === 'decision') {
    const ask = intent.ask
    state.capturedTurns.add(turnId)
    // 已经授权的返工还在跑/排队时，这不是新的分叉：先让它交回，别把房间停在一张卡上。
    const askStage = Number.isInteger(ask.stage) ? ask.stage : (room === null ? 0 : deliverableStageIndex(room))
    if (reworkPendingOf({ messages: store.readMessages(roomId), stageIndex: askStage })) {
      systemNotice({ store, roomId, text: '重做已经在跑，先让它交回；有要决定的事再开卡。' })
      return
    }
    // 开卡也问同一张表：已经有卡在等人时不再叠一张。
    const canAsk = roundGateOf({ room, action: 'decision.ask', by: COMMAND_BY.LEAD }).ok === true
    if (canAsk) {
      // 等用户拍板时基座群聊里只留规划师；被移出的人连 @ 都收不到。
      // 对齐开局已经只留规划师，不再重复改名单，免得撞上基座正在跑回合。
      const first = room.stages?.[0]
      const alreadyAlone = first?.title === '目标对齐' && first.state !== STAGE_STATE.passed
      if (!alreadyAlone && typeof setMembers === 'function') void setMembers(roomId, [memberId])
      const updated = applyRoundChange(store, roomId, current => {
        current.pendingDecision = ask
        return { events: [{ type: 'decision.asked', payload: { id: ask.id, stage: ask.stage, question: ask.question } }] }
      })
      if (updated !== null) emit?.('room', updated)
    }
    return
  }
  // 只是缺事实：记一个问题，暂停派活，等用户在下面回答。
  if (intent.action === 'question') {
    state.capturedTurns.add(turnId)
    // 例子没对上时，平台已经把“期望 vs 实际”原样给过规划师。这时再问人要输出，
    // 问的是一件平台已经答过的事——不暂停房间，把同一份事实再递一次，并说清下一步。
    const asked = askedForExampleOutput({
      store,
      roomId,
      stageIndex: room === null ? 0 : deliverableStageIndex(room),
      sendToMember,
      lead: memberId,
    })
    if (asked) return
    const canAsk = roundGateOf({ room, action: 'question.ask', by: COMMAND_BY.LEAD }).ok === true
    if (canAsk) {
      const updated = applyRoundChange(store, roomId, current => {
        current.openQuestion = intent.question.text
        return { events: [{ type: 'question.asked', payload: { text: intent.question.text } }] }
      })
      if (updated !== null) emit?.('room', updated)
    }
    return
  }
  // 启动态只有规划师：没有 submit_plan 就没人开工。先私下催一次，第二次收口给人。
  const planKey = `plan:${room.activeRoundId ?? ''}`
  const bootstrap = decideBootstrap({
    room,
    isLead,
    notified: planNudges?.has(planKey) === true,
  })
  if (bootstrap.action !== 'none') {
    state.capturedTurns.add(turnId)
    state.recordTurn(true)
    if (bootstrap.action === 'settle') {
      store.appendMessage(roomId, {
        kind: 'system',
        text: '规划师还没有提交队伍；这一轮先停在这里。回一句“继续”再试一次。',
      })
      // 说了停就要真的停：房间仍在“进行中”时，界面和评测都以为有人正在做。
      const updated = applyRoundChange(store, roomId, current => {
        const index = Array.isArray(current.stages)
          ? current.stages.findIndex(stage => stage.state === STAGE_STATE.active)
          : -1
        if (index < 0 || current.blocked?.reason === 'plan') return null
        current.blocked = { stage: index, reason: 'plan', at: Date.now() }
        return { events: [{ type: 'stage.blocked', payload: { stage: index, reason: 'plan' } }] }
      })
      if (updated !== null) emit?.('room', updated)
      return
    }
    planNudges?.add(planKey)
    if (typeof sendToMember === 'function') {
      void deliverSystem({
        store,
        roomId,
        memberId,
        text: [
          '你这一回合没有提交方案和队伍。现在只做一件事：调用 lodge_gate_submit_plan 提交阶段、工作包（含 clauseIds）、执行官和验收员；',
          '不要继续分析，不要再问用户。工具确实不可用时只回复一行“组队失败”和原因。',
          INTERNAL_PROMPT_MARKER,
        ].join('\n'),
        options: {
          intent: 'align',
          from: '组队流程',
          sendId: `plan-${turnId}`,
        },
        label: '提交方案提醒',
        send: (memberId, text, options) => sendToMember(memberId, text, options),
      }).catch(error => {
        systemNotice({ store, roomId, text: '没能再叫规划师提交队伍；待处理。', error })
      })
      return
    }
    store.appendMessage(roomId, { kind: 'system', text: '规划师没有提交队伍；待处理。' })
    return
  }
  // 规划师把目标对齐说清楚、又没有留下问题时，对齐这一步自动通过；
  // 这一步没有界面动作，等人只会让零准备开工停在第一屏。
  const alignIndex = room === null ? -1 : room.stages.findIndex(stage => stage.state === STAGE_STATE.active)
  if (
    alignIndex >= 0 &&
    typeof confirmStage === 'function' &&
    decideAlignAutoConfirm({ room, isLead, turn })
  ) {
    void Promise.resolve(confirmStage(roomId, alignIndex)).catch(() => {})
  }
  const stageIndex = room === null ? 0 : deliverableStageIndex(room)
  // 验收已通过、规划师也收过尾：系统收口，不再等人点一次确认。
  if (
    typeof confirmStage === 'function' &&
    decideSignoffAutoConfirm({ room, isLead, messages: store.readMessages(roomId), stageIndex })
  ) {
      // 系统收口失败要让人看见：accept 失败时返回 {ok:false}，吞掉它会让一个
      // 已经验收通过的房间永远停在这一步。
      const failure = error => store.appendMessage(roomId, {
        kind: 'system',
        text: '验收已通过，但没能自动收口；待处理。',
        meta: { reason: String(error?.message ?? error ?? '').slice(0, 200) },
      })
      void Promise.resolve(confirmStage(roomId, stageIndex, { by: 'system' }))
        .then(result => {
          if (result !== null && result?.ok === false) return failure(result.error)
          return undefined
        })
        .catch(failure)
    }
  return false
}
