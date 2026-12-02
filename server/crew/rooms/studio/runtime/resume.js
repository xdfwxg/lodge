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

export const createResume = ({
  store,
  roomId,
  emit,
  sendToMember,
  integrator,
  review,
  stageStarter,
  markResultReady,
  confirmStage = null,
}) => {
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
      for (const item of decision.items) {
        const from = item.fromMemberId ?? leadMemberOf(room)?.id ?? '房间'
        if (item.acted) {
          try {
            await sendToMember(
              item.memberId,
              '继续刚才没做完的部分；如果已经完成，只汇报结果和证据，不要从头再来。',
              { intent: 'handoff', from, sendId: `resume-${item.id}` },
            )
          } catch (error) {
            systemNotice({ store, roomId, text: '上次没做完的这一步没能续接；待处理。', error })
          }
          continue
        }
        if (item.prompt === '') {
          try {
            await stageStarter.startStage(room, stageIndex, { only: [item.memberId], rework: item.reason === 'rework' })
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
        updateAssignment(store, item.id, { resumedAt: Date.now() })
        try {
          await sendToMember(item.memberId, item.prompt, {
            intent: item.reason === 'review' ? 'review' : 'handoff',
            from,
            sendId: `resume-${item.id}`,
          })
          const cleared = store.updateRound(roomId, current => {
            if (current.blocked?.stage !== stageIndex) return null
            current.blocked = null
            return { events: [] }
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
        await markResultReady(room, stageIndex, decision.turnId, true, decision.text)
      }
      return
    }
    if (decision.action === 'start-stage') {
      await stageStarter.startStage(room, stageIndex)
    }
  }

  return resumeOnce
}
