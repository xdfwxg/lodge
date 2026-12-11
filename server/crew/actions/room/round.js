import { randomUUID } from 'node:crypto'
import { roomModeOfRoom } from '../../rooms/kinds.js'
import { accepted, created, fail, ok } from '../../result.js'
import { withAttachments } from '../../../../shared/attachments.js'
import { normalizeAttachments } from '../../attachments.js'
import { materializeAttachments, mergeInputs } from '../../inputs.js'
import { leavePause } from '../../pause.js'
import { PAUSE_REASON, ROOM_STATE, ROUND_STATUS, STAGE_STATE } from '../../../../shared/states.js'
import { usageBudgetExceeded } from '../../../../shared/usage.js'
import { BUDGET_SPENT, pauseForBudget } from '../../rounds/budget.js'
import { answerDecision } from '../../../../shared/decision.js'
import { leadMemberOf } from '../../room-members.js'
import { systemNotice } from '../../notices.js'
import { INTERNAL_PROMPT_MARKER } from '../../internal-prompts.js'
import { openRoomFromIntent } from './lodge.js'
import { siteOf } from '../../../../shared/egress-scope.js'
import { COMMAND_SOURCE, clearPlanWait, dispatchCommandOf, queueStudioEffect, roundGateOf } from '../../rooms/studio/runtime/facade.js'
import { COMMAND_BY } from '../../../../shared/studio-commands.js'
import { applyRoundEvents } from '../../rounds/command.js'

export const CONTINUE_TEXT = /^(继续|接着做|continue)[。.!！]?$/i

// 交付后只说一句“继续”，就是同一个目标的又一轮：目标、标题和 goalId 都沿用上一轮。
// 带了新内容的话仍按新任务处理，避免把“继续，把测试补上”误当成同一件事。
export const continuationOf = ({ text, lastRound }) => {
  const goal = typeof lastRound?.goal === 'string' ? lastRound.goal.trim() : ''
  if (goal === '' || lastRound?.status !== ROUND_STATUS.completed) return null
  const said = typeof text === 'string' ? text.trim() : ''
  if (!CONTINUE_TEXT.test(said)) return null
  return {
    goal,
    goalId: typeof lastRound.goalId === 'string' && lastRound.goalId !== '' ? lastRound.goalId : null,
  }
}

// 一轮工作的动作：开新一轮、发消息、人拍板、结束和退回。
export const createRoundActions = deps => {
  const {
    store, live, emit, roomFiles, startRound, stopRound, resumeRound, failRound, rejectRound,
    supersedeRound, humanHandoffStageOf, stages, chat, messageHandlers = {},
    recordMemory, resolveMerge, createRoom, executeRoom, readRoom, readMessages, appendMessage,
    attachments: attachmentsPort = null,
  } = deps

  return {
    // 已交付的房间里说一句要改什么：在同一个工作间开下一轮，不新建房间。
    rounds: async ({ room: input, readBody }) => {
      const gate = roundGateOf({
        room: readRoom(input.id) ?? input,
        action: 'round.start',
        by: COMMAND_BY.YOU,
      })
      if (gate.ok !== true) return fail(gate.code, gate.text)
      let room = input
      const body = await readBody()
      const text = typeof body.text === 'string' ? body.text.trim() : ''
      const normalized = normalizeAttachments(body.attachments)
      if (normalized.error !== undefined) return fail('invalid', normalized.error)
      const attachments = normalized.attachments
      if (text === '' && attachments.length === 0) return fail('invalid', '说一句这一轮要做什么')
      const prepared = await materializeAttachments({
        port: attachmentsPort,
        inputId: randomUUID(),
        attachments,
      })
      if (prepared.error !== undefined) return fail('upstream', prepared.error)
      const lastRound = typeof room.lastRoundId === 'string' && room.lastRoundId !== ''
        ? (store.readWorkRound?.(room.lastRoundId, room.id) ?? null)
        : null
      const continuation = continuationOf({ text, lastRound })
      const result = await startRound({
        store,
        live,
        emit,
        room,
        body: {
          goal: withAttachments(continuation?.goal ?? text, prepared.attachments),
          ...(continuation?.goalId === null || continuation?.goalId === undefined
            ? {}
            : { goalId: continuation.goalId }),
          ...(prepared.inputs.groups.length === 0 ? {} : { inputs: prepared.inputs }),
          ...(typeof body.projectId === 'string' ? { projectId: body.projectId } : {}),
          ...(body.plan !== null && typeof body.plan === 'object' ? { plan: body.plan } : {}),
          ...(Number.isFinite(Number(body.budgetMicroUsd)) ? { budgetMicroUsd: Number(body.budgetMicroUsd) } : {}),
          ...(Number.isFinite(Number(body.budgetTokens)) ? { budgetTokens: Number(body.budgetTokens) } : {}),
        },
        roomFiles,
        startMessage: {
          kind: 'chat',
          authorId: 'you',
          text,
          ...(attachments.length === 0 ? {} : { meta: { attachments } }),
        },
      })
      if (result?.ok !== true) return result
      const updated = result.body?.room ?? store.readRoom(room.id) ?? room
      emit('room', updated)
      return accepted({ room: updated })
    },

    // 界面房间的唯一主决定：人看过合同后按开始。评测/脚本房间走自动批准，不经过这里。
    'approve-contract': async ({ roomId, room: input, readBody }) => {
      const body = await readBody()
      const current = readRoom(roomId) ?? input
      // 需要人批的两种来源：房间本来就要人批，或合同是高风险（改受保护文件/并行改文件/只能人判断）。
      // 后一种房间的 approval 仍是 auto，所以这里只认“合同在等你批准”这一个事实。
      const gate = roundGateOf({ room: current, action: 'contract.approve', by: COMMAND_BY.YOU })
      if (gate.ok !== true) return fail(gate.code, gate.text)
      const round = current.workRound ?? {}
      if (round.contractApproval !== 'pending') return fail('conflict', '合同不在等你批准')
      const contract = round.plan?.contract ?? null
      const revision = Number(body.revision)
      if (contract === null || !Number.isInteger(revision) || revision !== Number(contract.revision)) {
        return fail('conflict', '合同版本对不上，刷新后再试')
      }
      try {
        store.appendFacts?.({
          roomId,
          roundId: round.id,
          actor: 'you',
          facts: [{
            type: 'contract.approved',
            idempotencyKey: `contract:${round.id}:${revision}:approved`,
            payload: {
              revision,
              hash: contract.hash,
              parentHash: contract.parentHash ?? '',
              contract,
              changes: contract.changes ?? [],
              approvedBy: 'you',
              approvedAt: Date.now(),
              planRevision: round.planRevision ?? 1,
            },
          }],
        })
      } catch {
        return fail('upstream', '合同批准没能落账；再试一次')
      }
      const updated = applyRoundEvents({
        store,
        roomId,
        events: [{ type: 'contract.approved', payload: { revision } }],
      })
      if (updated === null) return fail('conflict', '合同刚变过，刷新后再试')
      emit('room', updated)
      const workIndex = (updated.stages ?? []).findIndex((stage, index) => (
        index > 0 && stage?.spine !== true && stage?.state === STAGE_STATE.active
      ))
      if (workIndex >= 0) {
        try {
          const queued = await queueStudioEffect({
            store,
            live,
            roomId,
            roundId: updated.workRound?.id ?? round.id,
            kind: 'studio.dispatch',
            payload: dispatchCommandOf({ stageIndex: workIndex, source: COMMAND_SOURCE.PLATFORM }),
            dedupeKey: `studio.dispatch:${updated.workRound?.id ?? round.id}:${workIndex}:1`,
            fallback: () => live.startStage?.(updated, workIndex),
          })
          if (queued.handled !== true && queued.queued !== true) {
            return fail('upstream', '第一步没能开始；稍后再试')
          }
        } catch (error) {
          systemNotice({ store, roomId, text: '合同已批准，但第一步没能开始；稍后重试。', error })
          return fail('upstream', '第一步没能开始；稍后再试')
        }
      }
      return accepted({ room: updated })
    },

    messages: async ({ roomId, room: input, readBody }) => {
      let room = input
      const body = await readBody()
      const text = typeof body.text === 'string' ? body.text.trim() : ''
      const normalized = normalizeAttachments(body.attachments)
      if (normalized.error !== undefined) return fail('invalid', normalized.error)
      const attachments = normalized.attachments
      if (text === '' && attachments.length === 0) return fail('invalid', '消息不能为空，且不超过 8000 字')
      if (text.length > 8000) return fail('invalid', '消息不能为空，且不超过 8000 字')
      room = readRoom(room.id) ?? room
      // 人自己按的暂停，一开口就是继续：先恢复房间，再把这句话按原来的路交出去。
      // 只说“继续”时不需要再派一次活——resume 会把断点上的那一棒接回来。
      if (room.state === ROOM_STATE.paused && room.pauseReason === PAUSE_REASON.user && room.live === true) {
        const resumed = store.updateRoom(room.id, current => {
          if (current.state !== ROOM_STATE.paused || current.pauseReason !== PAUSE_REASON.user) return null
          leavePause(current)
          return { events: [{ type: 'room.resumed', payload: { reason: 'user-message' } }] }
        })
        if (resumed === null) return fail('conflict', '房间状态刚变过，再试一次')
        room = readRoom(roomId) ?? resumed
        emit('room', room)
        try { await live.resume?.(room.id) } catch {}
        if (CONTINUE_TEXT.test(text)) return accepted({ accepted: true })
      }
      // 停止、成员出错等其它暂停不接受输入：那不是“说句话就能继续”的暂停。
      if (room.state === ROOM_STATE.stopped) return fail('conflict', '房间已停止')
      if (room.state === ROOM_STATE.paused) return fail('conflict', '房间已暂停')
      // 额度用完的房间不再接话：再说一句就是再叫一次模型，钱从这里漏出去。
      if (usageBudgetExceeded(room)) {
        pauseForBudget({ store, emit, roomId: room.id })
        return fail('conflict', BUDGET_SPENT)
      }
      const mentions = Array.isArray(body.mentions)
        ? body.mentions.filter(id => typeof id === 'string' && id !== '').slice(0, 8)
        : []
      // 附件先物化成引擎可读的只读输入；提示词用返回的路径，消息里仍只留附件身份。
      // 房间还没连上也要物化：恢复/重新连上后，历史里的附件仍然要能被引擎读到。
      let promptAttachments = attachments
      let inputs = null
      if (attachments.length > 0) {
        const prepared = await materializeAttachments({
          port: attachmentsPort,
          inputId: randomUUID(),
          attachments,
        })
        if (prepared.error !== undefined) return fail('upstream', prepared.error)
        promptAttachments = prepared.attachments
        inputs = prepared.inputs
        // 输入组属于这一轮：房间的 inputs 由轮次视图组合，不能写进 room payload。
        const updated = applyRoundEvents({
          store,
          roomId: room.id,
          events: [{ type: 'round.inputs', payload: { inputs: mergeInputs(room.inputs, inputs) } }],
        })
        if (updated !== null) room = updated
      }
      const attachmentMeta = attachments.length === 0 ? {} : { attachments }
      const promptText = withAttachments(text, promptAttachments)
      if (room.live === true) {
        // 刚取消归档或刚恢复的房间可能还没 attach；先连上，再按房型送消息。
        if (live.isAttached?.(room.id) !== true) {
          try {
            await live.attach?.(room)
            room = readRoom(roomId) ?? room
          } catch {
            return fail('conflict', '房间现在没有连上，稍后再试')
          }
        }
        // 停下的一轮：用户开口就是接着做——机器先把同一轮接回来，目标不动，再把话交给规划师。
        if (room.workRound?.status === ROUND_STATUS.stopped) {
          if (typeof resumeRound !== 'function') return fail('conflict', '这一轮还没法接回来')
          const resumed = resumeRound({ store, live, emit, room })
          if (resumed?.ok !== true) return fail('conflict', resumed?.error ?? '这一轮没能接回来，再试一次')
          const current = readRoom(roomId) ?? room
          if (live.isAttached?.(room.id) !== true) {
            try {
              await live.attach?.(current)
            } catch {
              return fail('conflict', '房间现在没有连上，稍后再试')
            }
          }
          const lead = leadMemberOf(current)?.id ?? null
          // 工作室的群不靠 @ 唤醒（followMentions 关着）；用户开口就直接送给规划师。
          if (roomModeOfRoom(current)?.id === 'studio' && lead !== null) {
            await live.sendToMember(room.id, lead, promptText, { intent: 'message', from: 'you', ...(inputs === null ? {} : { inputs }) })
            return accepted({ accepted: true })
          }
          await live.send(room.id, promptText, { mentions: lead === null ? [] : [lead], ...(inputs === null ? {} : { inputs }) })
          return accepted({ accepted: true })
        }
        // 首轮没能启动、方案已经落库：这一步还在等一次派发。用户说一句，就把同一阶段重新开起来，
        // 不再把话交给规划师（它没有新方案可交，房间会一直停在这里）。
        if (room.roomType === 'studio' && room.blocked?.reason === 'setup' &&
          room.workRound?.plan !== null && room.workRound?.plan !== undefined) {
          const workIndex = (room.stages ?? []).findIndex(stage => (
            stage?.kind === 'deliverable' && stage?.state === STAGE_STATE.active
          ))
          if (workIndex >= 0 && typeof live.startStage === 'function') {
            if (promptText !== '') appendMessage(room.id, { kind: 'chat', authorId: 'you', text: promptText })
            try {
              const roundId = room.workRound?.id ?? room.activeRoundId ?? null
              const queued = await queueStudioEffect({
                store,
                live,
                roomId: room.id,
                roundId,
                kind: 'studio.dispatch',
                payload: dispatchCommandOf({ stageIndex: workIndex, source: COMMAND_SOURCE.PLATFORM }),
                dedupeKey: `studio.dispatch:${roundId ?? ''}:${workIndex}:setup`,
                fallback: () => live.startStage(room, workIndex),
              })
              if (queued.handled !== true && queued.queued !== true) {
                return fail('upstream', '这一步没能重新开起来；稍后再试')
              }
            } catch (error) {
              return fail('conflict', `这一步没能重新开起来：${String(error?.message ?? error).slice(0, 200)}`)
            }
            return accepted({ accepted: true })
          }
        }
        if (live.isAttached(room.id) !== true) return fail('conflict', '房间现在没有连上，稍后再试')
        if (live.busyReview(room.id)) return fail('conflict', '验收员还在看，等结论出来再继续')
        const mode = roomModeOfRoom(room)
        // 房型自己认领消息：聊天室处理叫所有人、点名和交给主持，工作室处理交给人后的重做。
        const handler = messageHandlers?.[mode?.id]
        if (typeof handler === 'function') {
          const handled = await handler(room, { text: promptText, mentions })
          if (handled !== null && handled !== undefined) {
            // 主持已经决定开房：从这里真正建出来。少这一步，决定会被平台悄悄丢掉。
            const intent = handled?.body?.intent ?? null
            if (handled?.ok === true && intent?.action === 'open') {
              return openRoomFromIntent({ deps, room, decision: intent, text, attachments: promptAttachments, inputs })
            }
            return handled
          }
        }
        // 用户用输入框回答了规划师的问题：先解除暂停，再把回答送到规划师。
        const wasQuestion = typeof room.openQuestion === 'string' && room.openQuestion.trim() !== ''
        if (wasQuestion) {
          const gate = roundGateOf({ room, action: 'question.answer', by: COMMAND_BY.YOU })
          if (gate.ok !== true) return fail(gate.code, gate.text)
          const updated = clearPlanWait({ store, roomId })
          if (updated !== null) emit('room', updated)
        }
        const lead = wasQuestion ? leadMemberOf(room)?.id ?? null : null
        const targets = lead === null ? mentions : [...new Set([...mentions, lead])]
        // 工作室的群不靠 @ 唤醒；没有交给人时，用户的话直接交给规划师。
        const studioLead = roomModeOfRoom(room)?.id === 'studio' ? (leadMemberOf(room)?.id ?? null) : null
        if (studioLead !== null) {
          // 人直接对规划师说话，等于重新给一次组队机会；否则两次失败后房间会永远停在对齐。
          if (room.workRound?.plan === null || room.workRound?.plan === undefined) {
            if (Number(room.planRejections ?? 0) > 0) {
              const reset = applyRoundEvents({ store, roomId, events: [{ type: 'plan.retried', payload: {} }] })
              if (reset !== null) emit('room', reset)
            }
          }
          await live.sendToMember(room.id, studioLead, promptText, { intent: 'message', from: 'you', ...(inputs === null ? {} : { inputs }) })
          return accepted({ accepted: true })
        }
        await live.send(room.id, promptText, { mentions: targets, ...(inputs === null ? {} : { inputs }) })
        return accepted({ accepted: true })
      }
      const message = appendMessage(roomId, { kind: 'chat', authorId: 'you', text: promptText, ...(attachments.length === 0 ? {} : { meta: attachmentMeta }) })
      const demoMessage = roomModeOfRoom(room)?.demoMessage
      if (room.demo === true && typeof demoMessage === 'string' && demoMessage !== '') {
        appendMessage(roomId, { kind: 'system', text: demoMessage })
      }
      const active = room.stages.find(stage => stage.state === STAGE_STATE.active)
      if (room.openQuestion !== null && active?.kind === 'decision') {
        const updated = clearPlanWait({ store, roomId })
        if (updated !== null) emit('room', updated)
      }
      return created({ message })
    },

    'human-choice': async ({ roomId, room, readBody }) => {
      if (room.state !== ROOM_STATE.active) return fail('conflict', '房间没有在跑')
      const body = await readBody()
      const stage = Number(body.stage)
      const choice = body.choice === 'accept' ? 'accept' : body.choice === 'rework' ? 'rework' : ''
      if (choice === '') return fail('invalid', '选择只能是接受或重做')
      const handoff = humanHandoffStageOf(room, readMessages(room.id))
      if (handoff !== stage) return fail('conflict', '这一步没有等你决定')
      if (choice === 'accept') {
        // 人选「直接判通过」就是人工放行：验收员退回过也照样签，房间留一条放行记录。
        const result = await stages.accept(room, { stage, force: true, humanRelease: true })
        if (result.ok === true) recordMemory(result.body?.room ?? readRoom(roomId))
        return result
      }
      return stages.rework(room, {
        stage,
        note: typeof body.note === 'string' ? body.note : '',
      })
    },

    accept: async ({ room, readBody }) => {
      const result = await stages.accept(room, await readBody())
      if (result.ok === true) recordMemory(result.body?.room ?? readRoom(room.id))
      return result
    },

    // 规划师给的决策卡：用户选一条路，记下来并把选择送回规划师；系统不替人选。
    decision: async ({ room, readBody }) => {
      const gate = roundGateOf({ room, action: 'decision.answer', by: COMMAND_BY.YOU })
      if (gate.ok !== true) return fail(gate.code, gate.text)
      const body = await readBody()
      const pending = room.pendingDecision
      if (pending === undefined || pending === null || pending.status !== 'open') {
        return fail('conflict', '现在没有等你决定的卡')
      }
      if (typeof body.decisionId === 'string' && body.decisionId !== '' && body.decisionId !== pending.id) {
        return fail('conflict', '这张决策卡已经过期；刷新后再选')
      }
      const result = answerDecision(
        pending,
        typeof body.optionId === 'string' ? body.optionId : '',
        Date.now(),
        typeof body.text === 'string' ? body.text : '',
      )
      if (result.error !== undefined) return fail('invalid', result.error)
      const answered = result.decision
      const updated = applyRoundEvents({
        store,
        roomId: room.id,
        events: [{
          type: 'decision.answered',
          payload: {
            id: answered.id,
            optionId: answered.answer?.optionId ?? null,
            status: answered.status,
            decision: answered,
          },
        }],
      })
      if (updated === null) return fail('conflict', '这张决策卡已经不在了')
      // 基座群聊仍只留规划师；等规划师排完、第一次派活时再把成员放回来。
      emit('room', store.readRoom(room.id) ?? updated)
      const chosen = answered.options?.find(option => option.id === answered.answer?.optionId)
      const written = answered.answer?.optionId === 'other' ? answered.answer?.text ?? '' : ''
      appendMessage(room.id, {
        kind: 'chat',
        authorId: 'you',
        text: answered.status === 'cancelled'
          ? '先不做这一步。'
          : written !== '' ? written : `选：${chosen?.title ?? answered.answer?.optionId}`,
      })
      if (answered.status === 'cancelled') {
        // 取消不是终点：给房间一个安静的落点，用户才知道接下来能说什么。
        systemNotice({ store, roomId: room.id, text: '这一步先不做；房间先停在这里，想换个方向直接说。' })
        return ok({ room: updated })
      }
      const lead = leadMemberOf(room)?.id ?? null
      if (lead === null) return fail('conflict', '房间里没有规划师，先加一位')
      const prompt = (written !== ''
        ? [
          `用户对「${pending.question}」没有选卡上的路，自己写的是：${written}`,
          '按用户写的这个方向继续；不要重复问同一个问题，也不要把选项再列一遍。',
        ]
        : [
          `用户对「${pending.question}」选了：${chosen?.title ?? answered.answer?.optionId}`,
          `会发生：${chosen?.effect ?? answered.answer?.effect ?? ''}`,
          '按这个方向继续；不要重复问同一个问题，也不要把选项再列一遍。',
        ]).concat([INTERNAL_PROMPT_MARKER]).join('\n')
      try {
        await live.sendToMember(room.id, lead, prompt, { intent: 'decision', from: 'you' })
      } catch {
        appendMessage(room.id, { kind: 'system', text: '选择记下了，但没能叫醒规划师；待处理。' })
      }
      return ok({ room: store.readRoom(room.id) ?? updated })
    },

    // 讨论有了结论：这间房进入执行。不再让另一次建房表单替人把结论抄一遍。
    execute: async ({ room, readBody }) => {
      if (room.roomType !== 'chat') return fail('conflict', '只有聊天室能从讨论进入执行')
      if (room.state !== ROOM_STATE.active) return fail('conflict', '房间已经停了')
      if (room.chat?.running === true) return fail('conflict', '这一轮还在讨论；等结论出来再进入执行')
      const body = await readBody()
      const messages = readMessages(room.id)
      const conclusionId = typeof body?.conclusionId === 'string' ? body.conclusionId : ''
      const conclusion = conclusionId !== ''
        ? messages.find(message => message.id === conclusionId && message.kind === 'chat_conclusion')
        : [...messages].reverse().find(message => message.kind === 'chat_conclusion')
      if (conclusion === undefined || conclusion === null) return fail('conflict', '讨论还没有结论；先把这一轮收口')
      if (typeof executeRoom !== 'function') return fail('conflict', '这一版还不能从讨论进入执行')
      const result = await executeRoom(room, {
        handoffBrief: conclusion.meta?.handoffBrief ?? null,
        handoffBriefReviewed: body?.handoffBriefReviewed === true,
      })
      if (result?.ok !== true) return result
      const updated = result.body?.room ?? readRoom(room.id) ?? room
      emit('room', updated)
      return accepted({ room: updated })
    },
    'chat-continue': async ({ room, readBody }) => chat.continue(room, await readBody()),
    'chat-resume': async ({ room, readBody }) => chat.restart(room, await readBody()),

    'reject-plan': async ({ room, readBody }) => {
      const gate = roundGateOf({ room, action: 'round.reject', by: COMMAND_BY.SYSTEM })
      if (gate.ok !== true) return fail(gate.code, gate.text)
      const body = await readBody()
      return rejectRound({
        store,
        live,
        emit,
        room,
        reason: typeof body.reason === 'string' ? body.reason.trim().slice(0, 2000) : '',
      })
    },

    'stop-round': async ({ room, readBody }) => {
      const gate = roundGateOf({ room, action: 'round.stop', by: COMMAND_BY.SYSTEM })
      if (gate.ok !== true) return fail(gate.code, gate.text)
      const body = await readBody()
      return stopRound({
        store,
        live,
        emit,
        room,
        reason: typeof body.reason === 'string' ? body.reason.trim().slice(0, 2000) : '',
      })
    },

    'fail-round': async ({ room, readBody }) => {
      const gate = roundGateOf({ room, action: 'round.fail', by: COMMAND_BY.SYSTEM })
      if (gate.ok !== true) return fail(gate.code, gate.text)
      const body = await readBody()
      return failRound({
        store,
        live,
        emit,
        room,
        reason: typeof body.reason === 'string' ? body.reason.trim().slice(0, 2000) : '',
      })
    },

    'supersede-round': async ({ room, readBody }) => {
      const gate = roundGateOf({ room, action: 'round.supersede', by: COMMAND_BY.SYSTEM })
      if (gate.ok !== true) return fail(gate.code, gate.text)
      return supersedeRound({
        store,
        live,
        emit,
        room,
        body: await readBody(),
        roomFiles,
      })
    },

    'resolve-merge': async ({ room }) => {
      const conflict = room.mergeConflict
      if (conflict !== null && conflict !== undefined) {
        const gate = roundGateOf({
          room,
          action: 'merge.resolve',
          by: COMMAND_BY.YOU,
          stageIndex: conflict.stage,
        })
        if (gate.ok !== true) return fail(gate.code, gate.text)
      }
      return resolveMerge(room)
    },

    // 边界外的网站被拒绝后，人做一次决定：把它加进这间房的边界（带理由），下一回合的租约才带上它。
    // 修改是持久的房间事实；重试由界面在同一动作里发起（复核没结论就再叫复核，其它按当前目标重试）。
    'allow-site': async ({ room: input, readBody }) => {
      const room = readRoom(input.id) ?? input
      const body = await readBody()
      const host = siteOf(body.host)
      const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 200) : ''
      if (host === '') return fail('invalid', '这不像一个网站地址')
      if (reason === '') return fail('invalid', '写一句为什么要加它')
      if (room.roomType !== 'studio') return fail('conflict', '只有工作室有这一步的边界')
      const at = Date.now()
      // 允许的网站是房间级事实；边界卡是轮次字段。没有活动轮次时只改房间，新轮次会重新推边界。
      const updated = store.updateRoom(room.id, current => {
        current.egressSites = [...new Set([...(Array.isArray(current.egressSites) ? current.egressSites : []), host])]
        current.egressAmendments = [
          ...(Array.isArray(current.egressAmendments) ? current.egressAmendments : []),
          { host, reason, at },
        ]
        // 没有活动轮次时边界卡只能在房间上（新轮次会重新推边界）；有轮次时走 boundary.amended。
        if ((room.workRound === null || room.workRound === undefined) && current.boundary !== null && typeof current.boundary === 'object') {
          current.boundary.sites = [...new Set([...(Array.isArray(current.boundary.sites) ? current.boundary.sites : []), host])]
          current.boundary.amendments = [
            ...(Array.isArray(current.boundary.amendments) ? current.boundary.amendments : []),
            { host, reason, at },
          ]
        }
        return { events: [{ type: 'room.egress_amended', payload: { host, reason } }] }
      })
      if (room.workRound !== null && room.workRound !== undefined && room.boundary !== null && typeof room.boundary === 'object') {
        const boundary = {
          ...room.boundary,
          sites: [...new Set([...(Array.isArray(room.boundary.sites) ? room.boundary.sites : []), host])],
          amendments: [
            ...(Array.isArray(room.boundary.amendments) ? room.boundary.amendments : []),
            { host, reason, at },
          ],
        }
        applyRoundEvents({ store, roomId: room.id, events: [{ type: 'boundary.amended', payload: { boundary } }] })
      }
      if (updated === null) return fail('not_found', '没有这个房间')
      appendMessage(room.id, {
        kind: 'system',
        text: `这间房的边界加上了 ${host}：${reason}`,
        meta: { kind: 'egress_amended', host },
      })
      emit('room', store.readRoom(room.id) ?? updated)
      return ok({ room: store.readRoom(room.id) ?? updated })
    },

    rework: async ({ room, readBody }) => stages.rework(room, await readBody()),
    retry: async ({ room, readBody }) => stages.retry(room, await readBody()),
    rewind: async ({ room, readBody }) => stages.rewind(room, await readBody()),
  }
}
