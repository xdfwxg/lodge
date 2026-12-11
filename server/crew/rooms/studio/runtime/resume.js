import { evidenceView } from '../../../evidence.js'
import { reviewState, reworkFloor } from '../acceptance/verifiers.js'
import {
  activeDispatchAssignments as activeDispatch,
  closeAssignment,
  isOpenAssignment,
  updateAssignment,
} from '../../../assignments.js'
import { dispatchOf } from '../../../assignment-projections.js'
import { leadMemberOf, workerIds } from '../../../room-members.js'
import { workspaceOf } from './workspace.js'
import { systemNotice } from '../../../notices.js'
import { STAGE_STATE } from '../../../../../shared/states.js'
import { decideResume } from '../plan/resume-decision.js'
import { applyRoundEvents } from '../../../rounds/command.js'
import { COMMAND_BY } from '../../../../../shared/studio-commands.js'
import { roundGateOf } from '../round-gate.js'
import { taskPackageOf } from '../../../task-package.js'
import { missingTurnFactsOf } from '../plan/turn-facts.js'
import { holdForMissingFacts } from './facts-gate.js'
import { studioWorkerPrompt } from './prompts.js'

// 续接不是“再喊一声继续”：引擎不一定会话续跑，交回的必须是完整任务包。
// 已做过动作的成员也带上原任务包，避免换会话后只剩一句“继续”而没有目标、契约和证据。
export const resumeBodyOf = item => {
  const base = '继续刚才没做完的部分；如果已经完成，只汇报结果和证据，不要从头再来。'
  const task = typeof item?.prompt === 'string' ? item.prompt.trim() : ''
  return task === '' ? base : `${base}\n\n这一步完整的任务包（按它核对后接着做）：\n${task}`
}

export const createResume = ({
  store,
  roomId,
  emit,
  sendToMember,
  integrator,
  review,
  stageStarter,
  queueWork = null,
  markResultReady,
  confirmStage = null,
}) => {
  // 续接也是入口：房间在等人/暂停、阶段不在跑时，不把旧回合重新叫起来。
  const can = (action, room, stageIndex) => {
    const current = store.readRoom(roomId) ?? room
    const gate = roundGateOf({
      room: current,
      action,
      by: COMMAND_BY.SYSTEM,
      stageIndex,
    })
    if (gate.ok === true) return true
    systemNotice({ store, roomId, text: `这一步现在不能继续：${gate.text}` })
    return false
  }

  const resumeOnce = async () => {
    const room = store.readRoom(roomId)
    if (room === null) return
    const workers = workerIds(room)
    const messages = store.readMessages(roomId)
    const stageIndex = (room.stages ?? []).findIndex(stage => stage.state === STAGE_STATE.active)
    const stage = room.stages?.[stageIndex] ?? null
    const floor = stageIndex >= 0 ? reworkFloor(messages, stageIndex) : 0
    const evidence = stageIndex >= 0
      ? evidenceView(messages).forStageAll(stageIndex, {
        after: floor,
        where: message => room.demo === true || message.meta?.simulated !== true,
      })
      : []
    const dispatch = stageIndex >= 0 ? dispatchOf(store, roomId, stageIndex) : null
    const openDispatch = stageIndex >= 0 ? activeDispatch(store, roomId, stageIndex).filter(isOpenAssignment) : []
    const reviewOutcome = stageIndex >= 0
      ? reviewState({ room, evidence: store.readEvidence?.(roomId), messages, stageIndex })
      : null
    const decision = decideResume({
      room,
      workers,
      messages,
      evidence,
      dispatch,
      openAssignments: openDispatch,
      reviewOutcome,
      stageIndex,
      stage,
    })

    if (decision.action === 'none') return
    if (decision.action === 'complete') {
      if (typeof confirmStage !== 'function') return
      try {
        await confirmStage(roomId, room.stages.length - 1, { by: 'system' })
      } catch (error) {
        systemNotice({ store, roomId, text: '验收已经通过，但没能自动交付；待处理。', error })
      }
      return
    }
    if (decision.action === 'assignments') {
      if (!can('dispatch', room, stageIndex)) return
      // 续接发出去的是完整任务包：缺哪一块就不发，别让引擎按上一次的残句猜。
      const factsOf = item => {
        // 并行派发的一个工作包只覆盖一组条款：按交接里记下的条款找回同一个包，
        // 不能把整步的默认包当成它，否则续接会把范围放大。
        const clauseIds = Array.isArray(item.clauseIds) ? item.clauseIds : []
        const packages = Array.isArray(stage?.packages) ? stage.packages : []
        const sorted = list => [...list].map(String).sort().join('\u0000')
        const workPackage = clauseIds.length === 0
          ? null
          : packages.find(pkg => sorted(Array.isArray(pkg.clauseIds) ? pkg.clauseIds : []) === sorted(clauseIds)) ?? null
        // 返工续接保持退回时的范围：只带还开着的要求，不放大回整步。
        const focusClauseIds = Array.isArray(item.focusClauseIds) ? item.focusClauseIds : []
        const task = taskPackageOf({
          room,
          memberId: item.memberId,
          messages,
          stage,
          workPackage,
          stageIndex,
          ...(focusClauseIds.length === 0 ? {} : { focusClauseIds }),
        })
        const kind = item.reason === 'review' ? 'review' : (item.reason === 'rework' ? 'rework' : 'dispatch')
        const latestDelivery = kind === 'review'
          ? [...evidence].reverse().find(message => message.meta?.kind === 'result') ?? null
          : null
        return { task, ...missingTurnFactsOf(kind, { package: task, stageIndex, room, messages, evidence: latestDelivery }) }
      }
      const holdForFacts = (item, missing) => holdForMissingFacts({
        store,
        roomId,
        kind: item.reason === 'review' ? 'review' : (item.reason === 'rework' ? 'rework' : 'dispatch'),
        stage: stageIndex,
        missing,
        prefix: '继续这一步',
        extra: { memberId: item.memberId, assignmentId: item.id },
      })
      // 交接时的契约版本和现在不一致：旧提示词里的要求/例子已经过期，按核对过的包重渲染。
      const currentRevision = Number.isInteger(stage?.contractRevision)
        ? stage.contractRevision
        : (Number.isInteger(room.plan?.contract?.revision) ? room.plan.contract.revision : null)
      const promptFor = (item, task) => {
        const stale = Number.isInteger(item.contractRevision) &&
          Number.isInteger(currentRevision) &&
          item.contractRevision !== currentRevision
        if (!stale) return item.prompt
        const caps = (() => {
          try { return workspaceOf(room).capabilities?.() ?? {} } catch { return {} }
        })()
        // 重做提示带着这一次退回的原因；重渲染时不能把它丢掉。
        const note = item.reason === 'rework'
          ? [...messages].reverse().find(message => (
            message.kind === 'rework' && (message.meta?.stage ?? 0) === stageIndex
          ))?.text ?? ''
          : ''
        return studioWorkerPrompt({
          room,
          messages,
          memberId: item.memberId,
          stage,
          task,
          index: stageIndex,
          rework: item.reason === 'rework',
          note,
          readOnly: false,
          workspace: { candidate: caps.candidate === true, isolation: caps.isolation },
          port: room.ports?.[item.memberId],
          environment: room.workspaceEnv?.[item.memberId],
        })
      }
      for (const item of decision.items) {
        const from = item.fromMemberId ?? leadMemberOf(room)?.id ?? '房间'
        if (item.acted) {
          const facts = factsOf(item)
          if (facts.missing.length > 0) {
            holdForFacts(item, facts.missing)
            continue
          }
          try {
            await sendToMember(
              item.memberId,
              resumeBodyOf({ ...item, prompt: promptFor(item, facts.task) }),
              // 同一拍续接：带上刚核对过的任务包，别只带派发时的旧文本。
              { intent: 'handoff', from, sendId: `resume-${item.id}`, task: facts.task },
            )
          } catch (error) {
            systemNotice({ store, roomId, text: '上次没做完的这一步没能续接；待处理。', error })
          }
          continue
        }
        if (item.prompt === '') {
          try {
            if (typeof queueWork === 'function') {
              await queueWork({
                stageIndex,
                rework: item.reason === 'rework',
                source: 'platform',
                only: [item.memberId],
                ...(item.focusClauseIds.length === 0 ? {} : { focusClauseIds: item.focusClauseIds }),
              })
            } else {
              await stageStarter.startStage(room, stageIndex, {
                only: [item.memberId],
                rework: item.reason === 'rework',
                source: 'platform',
                ...(item.focusClauseIds.length === 0 ? {} : { focusClauseIds: item.focusClauseIds }),
              })
            }
          } catch (error) {
            systemNotice({ store, roomId, text: '上次没做完的这一步没能继续；待处理。', error })
          }
          continue
        }
        if (item.resumedAt != null) {
          closeAssignment(store, item.id, 'failed')
          systemNotice({ store, roomId, text: '这一步重启后仍然没有产出；待处理。' })
          continue
        }
        const facts = factsOf(item)
        if (facts.missing.length > 0) {
          holdForFacts(item, facts.missing)
          continue
        }
        try {
          await sendToMember(item.memberId, promptFor(item, facts.task), {
            intent: item.reason === 'review' ? 'review' : 'handoff',
            from,
            sendId: `resume-${item.id}`,
            task: facts.task,
          })
          // 只有真的送出去了才算“已经接过一次”：送失败要留给下一次重启重试，
          // 不能先把账记上，下一次重启直接把它判成“仍然没有产出”。
          updateAssignment(store, item.id, { resumedAt: Date.now() })
          const cleared = applyRoundEvents({
            store,
            roomId,
            events: [{ type: 'stage.unblocked', payload: { stage: stageIndex } }],
          })
          if (cleared !== null) emit?.('room', cleared)
        } catch (error) {
          systemNotice({ store, roomId, text: '上次没做完的这一步没能继续；待处理。', error })
        }
      }
      return
    }
    if (decision.action === 'stalled') {
      systemNotice({
        store,
        roomId,
        text: '上次没做完的这一步仍然没有产出；待处理。',
        meta: { stall: { stage: stageIndex } },
      })
      emit?.('room', store.readRoom(roomId))
      return
    }
    if (decision.action === 'integrate') {
      await integrator.enqueue(() => integrator.integrate({
        stageIndex,
        workers: decision.workers,
        base: decision.base ?? workspaceOf(room).head({ path: room.repoPath }),
        turnId: decision.turnId,
        failed: decision.failed,
      }))
      return
    }
    if (decision.action === 'review') {
      if (!can('review.request', room, stageIndex)) return
      try {
        await review.request(stageIndex)
      } catch (error) {
        systemNotice({ store, roomId, text: '这一步上次没做完，已经停了；待处理。', error })
      }
      return
    }
    if (decision.action === 'confirm') {
      if (typeof confirmStage !== 'function') return
      try {
        const result = await confirmStage(roomId, stageIndex, { by: 'system' })
        if (result !== null && result?.ok === false) {
          systemNotice({ store, roomId, text: `验收已经通过，但没能自动交付：${result.error ?? '待处理'}。` })
        }
      } catch (error) {
        systemNotice({ store, roomId, text: '验收已经通过，但没能自动交付；待处理。', error })
      }
      return
    }
    if (decision.action === 'mark-result') {
      if (decision.turnId !== '') {
        // 续接 capture 时把这一回合的身份和边界交给同一个结果入口；
        // 没有成员 id 时只能按房间集成目录算改动，属主和写边界都会错位。
        const assignment = decision.assignmentId === null || typeof store.readAssignment !== 'function'
          ? null
          : store.readAssignment(decision.assignmentId, roomId)
        await markResultReady(
          room,
          stageIndex,
          decision.turnId,
          true,
          decision.text,
          decision.memberId ?? '',
          decision.grant ?? null,
          {
            scope: Array.isArray(assignment?.context?.repairScope) ? assignment.context.repairScope : [],
            ...(decision.submission === null || decision.submission === undefined
              ? {}
              : { submission: decision.submission }),
          },
        )
      }
      return
    }
    if (decision.action === 'start-stage') {
      if (!can('dispatch', room, stageIndex)) return
      if (typeof queueWork === 'function') {
        await queueWork({ stageIndex, source: 'platform' })
      } else {
        await stageStarter.startStage(room, stageIndex, { source: 'platform' })
      }
    }
  }

  return resumeOnce
}
