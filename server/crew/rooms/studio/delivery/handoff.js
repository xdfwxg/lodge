import { randomUUID } from 'node:crypto'
import { assignmentPhaseOf, closeReasonOf, createAssignment, markDeliveryFailed, markSent, updateAssignment } from '../../../assignments.js'
import { taskEnvironmentOf } from '../../../task-environment.js'
import { assignmentDigest, beatOf, decideHandoffDelivery } from '../plan/handoff-decision.js'
import { recordTaskPackage } from '../../../task-package-manifest.js'
import { assignmentHashOf } from '../../../assignment-hash.js'

// 接力只做一件事：写一条 Assignment，再把它投递给目标成员。
// 群里那条 @ 由 projection.js 统一投影，这里不写消息，也不拼 @。
export const createHandoff = ({ store, roomId, sendToMember, emit }) => {
  const trigger = async ({
    room,
    stage,
    index,
    from,
    to,
    reason,
    prompt,
    evidence = null,
    verdict = null,
    candidate = null,
    rework = false,
    context = {},
    parentAssignmentId = null,
    privateRoom = false,
    beat = null,
    task = null,
    beforeSend = null,
  }) => {
    const current = store.readRoom(roomId) ?? room
    const body = String(prompt ?? '').trim()
    const beatToken = beatOf(beat, beat?.fresh === true ? randomUUID() : '')
    const deliveryKey = `a-${assignmentDigest({ roomId, index, from, to, reason, evidence, candidate, rework, parentAssignmentId, beat: beatToken })}`
    const existing = store.readAssignment(deliveryKey, roomId)
    const phase = existing === null ? null : assignmentPhaseOf(existing)
    const closeReason = existing === null ? null : closeReasonOf(existing)
    // 已经交回或正在做的交接不再重复唤醒；同一次交接只发一次。
    const delivery = decideHandoffDelivery({ existing, phase, closeReason })
    if (delivery.action === 'dedupe') {
      // 被去重吞掉的一次接力必须留痕：真房两次「再派一次」之后什么都没有，
      // 正是没有这条记录，只能靠十五分钟超时猜。
      store.appendEvent(roomId, 'handoff.deduped', {
        stage: index,
        to,
        reason,
        beat: beatToken,
        existing: assignmentPhaseOf(existing),
        assignmentId: existing.id,
      })
      return existing
    }
    // 只有“送达失败”的那条能重开；工作失败（超时、没产出、退回）是另一拍。
    const { created, deliveryRetry } = delivery
    const brief = {
      stageTitle: stage?.title ?? '',
      kind: stage?.kind ?? '',
      goal: current.goal ?? '',
      done: Array.isArray(current.plan?.done) ? current.plan.done.slice(0, 6) : [],
      constraints: Array.isArray(current.constraints) ? current.constraints.slice(0, 6) : [],
      prompt: body,
      environment: taskEnvironmentOf({ room: current, memberId: to }),
    }
    const assignmentHash = assignmentHashOf({
      taskContentHash: task?.taskContentHash ?? null,
      memberId: to,
      workPackage: task?.workPackage ?? null,
      reason,
    })
    const nextContext = {
      ...context,
      ...(candidate === null ? {} : { candidate }),
      ...(evidence?.id === undefined ? {} : { evidenceId: evidence.id }),
      ...(verdict?.id === undefined ? {} : { verdictId: verdict.id }),
      ...(typeof task?.taskContentHash === 'string' && task.taskContentHash !== ''
        ? { taskContentHash: task.taskContentHash }
        : {}),
      // 交接时的契约版本：续接时和当前版本比，旧提示词不能当成新任务发回去。
      ...(Number.isInteger(task?.contract?.revision) ? { contractRevision: task.contract.revision } : {}),
      ...(assignmentHash === null ? {} : { assignmentHash }),
    }
    const assignment = created
      ? createAssignment({
        store,
        id: existing === null ? deliveryKey : `${deliveryKey}-${randomUUID().slice(0, 8)}`,
        roomId,
        stageIndex: index,
        fromMemberId: from,
        toMemberId: to,
        reason,
        brief,
        context: nextContext,
        evidenceIds: evidence?.id === undefined ? [] : [evidence.id],
        parentAssignmentId: existing === null ? parentAssignmentId : existing.id,
      })
      : existing
    if (deliveryRetry) {
      // 同一拍重开：带上这次调用最新的 brief/context，别让账本停在旧内容上。
      updateAssignment(store, assignment.id, {
        brief,
        context: nextContext,
        ...(evidence?.id === undefined
          ? {}
          : { evidenceIds: [...new Set([...(assignment.evidenceIds ?? []), evidence.id])] }),
      })
    }
    // 包只存一份：按 taskContentHash 幂等；assignment 的事件和 context 只带引用。
    if (task !== null) recordTaskPackage({ store, roomId, task })
    if (created) {
      store.appendEvent(roomId, 'assignment.created', {
        assignmentId: assignment.id,
        stage: index,
        from,
        to,
        reason,
        fromMemberId: from,
        parentAssignmentId: assignment.parentAssignmentId ?? null,
        ...(typeof task?.taskContentHash === 'string' && task.taskContentHash !== ''
          ? { taskContentHash: task.taskContentHash }
          : {}),
        ...(assignmentHash === null ? {} : { assignmentHash }),
      })
    }
    // 交接账本落定后，任务包才拿得到自己的 assignment 身份；投递和回执用同一份。
    if (task !== null && task.identity !== null && typeof task.identity === 'object') {
      task.identity.assignmentId = assignment.id
    }
    try {
      if (typeof beforeSend === 'function') await beforeSend(assignment)
      await sendToMember(to, body, {
        intent: reason === 'review' ? 'review' : 'handoff',
        from,
        sendId: assignment.id,
        ...(privateRoom === true ? { privateRoom: true } : {}),
        ...(task === null ? {} : { task }),
      })
      const sent = markSent(store, assignment.id)
      return sent ?? assignment
    } catch (error) {
      markDeliveryFailed(store, assignment.id)
      throw error
    }
  }

  return { trigger }
}
