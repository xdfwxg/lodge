import { createHash, randomUUID } from 'node:crypto'
import { closeReasonOf, createAssignment, transitionAssignment, updateAssignment } from '../../../assignments.js'
import { armAssignmentLease } from '../plan/assignment-lease.js'
import { ASSIGNMENT_STATUS } from '../../../../../shared/states.js'

// 一拍交接的身份：同一拍重投仍幂等，新一拍（新一轮重做、换了父任务）必须生成新 Assignment。
// 键里只放账本上的事实，不放调用方随手写的字符串——真房里被吞掉的几次交接，
// 都是两个不相干的动作凑出了同一个键。
const assignmentDigest = ({ roomId, index, from, to, reason, evidence, candidate, rework, parentAssignmentId, beat }) => (
  createHash('sha256')
    .update(JSON.stringify({
      roomId,
      index,
      from,
      to,
      reason,
      evidenceId: evidence?.id ?? '',
      candidate: candidate ?? '',
      rework,
      parentAssignmentId: parentAssignmentId ?? '',
      beat,
    }))
    .digest('hex')
    .slice(0, 32)
)

// 一拍由平台从事实派生，调用方只能指认是哪一件事实：
// - fresh：这一次就是要再发一次（提醒、追问），每次都是新的一拍；
// - message / evidence / verdict：账本里已存在的 id，同一个事实就是同一拍；
// - attempt：同一步、同一位成员的第几次重试。
// 认不出形状就抛错：悄悄退化成“没有拍”，正是交接被去重吞掉的来源。
const beatOf = beat => {
  if (beat === null || beat === undefined) return ''
  if (beat.fresh === true) return `fresh:${randomUUID()}`
  for (const kind of ['message', 'evidence', 'verdict']) {
    const value = beat[kind]
    if (typeof value === 'string' && value.trim() !== '') return `${kind}:${value.trim()}`
  }
  if (Number.isInteger(beat.attempt) && beat.attempt > 0) return `attempt:${beat.attempt}`
  throw new Error('交接的 beat 要指认一件事：fresh、message、evidence、verdict 或 attempt')
}

const LEASE_MS = 30 * 60_000
const leaseOf = () => {
  const at = Date.now()
  return { token: randomUUID(), at, expiresAt: at + LEASE_MS }
}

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
  }) => {
    const current = store.readRoom(roomId) ?? room
    const body = String(prompt ?? '').trim()
    const beatToken = beatOf(beat)
    const deliveryKey = `a-${assignmentDigest({ roomId, index, from, to, reason, evidence, candidate, rework, parentAssignmentId, beat: beatToken })}`
    const existing = store.readAssignment(deliveryKey, roomId)
    // 已经交回或正在做的交接不再重复唤醒；同一次交接只发一次。
    if (existing !== null && (
      (existing.closedAt == null && (existing.sentAt != null || existing.submittedAt != null)) ||
      (existing.closedAt != null && closeReasonOf(existing) !== 'failed')
    )) {
      // 被去重吞掉的一次接力必须留痕：真房两次「再派一次」之后什么都没有，
      // 正是没有这条记录，只能靠十五分钟超时猜。
      store.appendEvent(roomId, 'handoff.deduped', {
        stage: index,
        to,
        reason,
        beat: beatToken,
        existing: existing.status,
        assignmentId: existing.id,
      })
      return existing
    }
    // 只有“送达失败”的那条能重开；工作失败（超时、没产出、退回）是另一拍。
    const deliveryRetry = existing !== null &&
      existing.deliveryFailed === true &&
      existing.closedAt == null &&
      existing.sentAt == null
    const created = existing === null || (closeReasonOf(existing) === 'failed' && !deliveryRetry)
    const brief = {
      stageTitle: stage?.title ?? '',
      kind: stage?.kind ?? '',
      goal: current.goal ?? '',
      done: Array.isArray(current.plan?.done) ? current.plan.done.slice(0, 6) : [],
      constraints: Array.isArray(current.constraints) ? current.constraints.slice(0, 6) : [],
      prompt: body,
    }
    const nextContext = {
      ...context,
      ...(candidate === null ? {} : { candidate }),
      ...(evidence?.id === undefined ? {} : { evidenceId: evidence.id }),
      ...(verdict?.id === undefined ? {} : { verdictId: verdict.id }),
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
        status: ASSIGNMENT_STATUS.created,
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
    if (created) {
      store.appendEvent(roomId, 'assignment.created', {
        assignmentId: assignment.id,
        stage: index,
        from,
        to,
        reason,
      })
    }
    const sentPatch = () => ({
      sendId: assignment.id,
      sentAt: Date.now(),
      lease: leaseOf(),
      finishedAt: null,
      resultText: '',
      deliveryFailed: false,
      turnId: null,
    })
    try {
      await sendToMember(to, body, {
        intent: reason === 'review' ? 'review' : 'handoff',
        from,
        sendId: assignment.id,
        ...(privateRoom === true ? { privateRoom: true } : {}),
      })
      const sent = transitionAssignment(store, assignment.id, 'sent', sentPatch())
      armAssignmentLease({
        store,
        roomId,
        assignmentId: assignment.id,
        stage: index,
        memberId: to,
        roundId: store.readRoom(roomId)?.workRound?.id ?? null,
      })
      return sent ?? assignment
    } catch (error) {
      const reasonText = String(error?.message ?? error)
      transitionAssignment(store, assignment.id, 'failed', {
        resultText: reasonText,
        deliveryFailed: true,
      })
      throw error
    }
  }

  return { trigger }
}
