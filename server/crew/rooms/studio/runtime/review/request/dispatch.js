import { evidenceView } from '../../../../../evidence.js'
import * as log from '../../../../../log.js'
import { appendHandoffProjection } from '../../projection.js'
import { handoffText } from '../../handoff-text.js'
import { reject } from '../../../../../result.js'
import { beginWriteGuard } from '../../../../../workspace/guard.js'
import { ensurePreviews } from '../../../delivery/previews.js'
import { applyRoundEvents } from '../../../../../rounds/command.js'
import { leadMemberOf, workerIds } from '../../../../../room-members.js'
import { activeDispatchAssignments } from '../../../../../assignments.js'
import { memberDisplayName } from '../../../../../members/labels.js'
import { sanitizeUntrusted } from '../../../../../../../shared/untrusted-text.js'
import { stepNumberAt } from '../../../../../../../shared/step-label.js'
import { decideReviewRound } from '../../../plan/review-request-decision.js'
import { reviewGuidanceFor } from '../../../../../orchestration/index.js'
import { taskPackageOf } from '../../../../../task-package.js'
import { WAIT_KIND, WAIT_TTL_MS, openWait } from '../../../../../waits.js'
import { prepareVerifier } from './verifier-setup.js'
import { reviewBeatOf } from './beat.js'

// 把复核请求送到验收员：渲染预览、固定这一轮、逐人准备（verifier-setup）、发送、等待、收尾。
// 这里只做派发和账本；判定与收口在 settle，单票在 verdict。
export const dispatchReview = async ({
  store,
  roomId,
  room,
  session,
  stage,
  stageIndex,
  evidence,
  ids,
  blind,
  outcome,
  fixed,
  targets,
  sameEvidence,
  previews = null,
  attachments = null,
  memberEnv = null,
  recheck = false,
  retried = false,
  attempts = [],
  handoffTrigger,
  acceptance,
  receiptTask,
  selfCheckReceipts,
  messages,
  reviewWorkspace,
  canRefreshCopy,
  reviewRef,
}) => {
  const meta = evidence.meta
  // 平台先把交付渲染成图；能看图的验收员可以核对客观内容，视觉效果由人看。
  // 任务里作为输入的原图也一起附上，验收员不用自己去找参照物。
  const previewTask = taskPackageOf({ room, messages, stage, stageIndex })
  const shots = await ensurePreviews({
    room,
    stageIndex,
    evidence,
    capture: previews?.capture,
    render: previews?.render,
    audit: previews?.audit,
    attachments,
    inputs: previewTask.inputs,
    savePreviews: previews => applyRoundEvents({
      store,
      roomId,
      events: [{ type: 'preview.captured', payload: { previews } }],
    }),
  })
  const reviewGuidance = reviewGuidanceFor(room)
  // 自动重发的上限跟着这一份证据走，并且要能扛过重启：以前它只在内存里，
  // 重启后同一份证据又能再自动重发一次，交接也会再多一条。
  const roundDecision = decideReviewRound({
    ids: fixed,
    outcome,
    stageIndex,
    // 新的一拍从零开始；同一份证据的补发沿用已经收到的通过票。
    recheck: recheck === true || !sameEvidence,
    evidence,
    retried,
    roomRetried: room?.reviewRetried ?? null,
    attempts,
    targets,
  })
  const { alreadyRetried, nextRound } = roundDecision
  session.begin(nextRound)
  applyRoundEvents({
    store,
    roomId,
    events: [{
      type: 'review.retried',
      payload: { stage: stageIndex, at: Date.now(), evidenceId: evidence.id, retried: alreadyRetried, reviewers: [...fixed] },
    }],
  })
  store.appendEvent(roomId, 'review.requested', {
    stage: stageIndex,
    evidenceId: evidence.id,
    verifiers: targets,
  })
  // 复核请求的 @ 由真正产出这份结果的人发出；没有产出人时退回这一步的执行者。
  const evidenceAuthor = typeof evidence.authorId === 'string' && workerIds(room).includes(evidence.authorId)
    ? evidence.authorId
    : ''
  const senderId = evidenceAuthor ||
    (Array.isArray(stage?.assignees) ? stage.assignees : []).find(id => workerIds(room).includes(id)) ||
    workerIds(room)[0] || 'lodge'
  const failures = []
  for (const verifier of targets) {
    const setup = await prepareVerifier({
      store,
      roomId,
      room,
      stage,
      stageIndex,
      verifier,
      targets,
      ids,
      blind,
      evidence,
      meta,
      messages,
      acceptance,
      receiptTask,
      selfCheckReceipts,
      shots,
      reviewGuidance,
      reviewWorkspace,
      canRefreshCopy,
      reviewRef,
      memberEnv,
    })
    if (setup.ok !== true) {
      failures.push(setup.failure)
      continue
    }
    const { verifierName, task, prompt, request, obligationId } = setup
    nextRound.requests.set(verifier, request)
    const source = evidenceView(messages).forStage(stageIndex, { kind: 'turn' })?.authorId
    const parent = activeDispatchAssignments(store, roomId, stageIndex)
      .filter(item => item.toMemberId === (source ?? evidence.authorId))
      .at(-1)
      ?? activeDispatchAssignments(store, roomId, stageIndex).at(-1)
      ?? null
    try {
      request.assignment = await handoffTrigger({
        room,
        stage,
        index: stageIndex,
        from: source ?? evidence.authorId ?? leadMemberOf(room)?.id ?? 'you',
        to: verifier,
        reason: 'review',
        prompt,
        privateRoom: blind,
        task,
        evidence,
        verdict: outcome.verdicts?.at(-1) ?? null,
        context: { obligationId },
        parentAssignmentId: parent?.id ?? null,
        // 同一份证据、同一位验收员、同一次重发状态 = 同一次交接。重启后重新发起复核时，
        // 交接账本能认出“这一拍已经发过”，不会再多出一条并行的复核。
        // 真的自动重发一次时 retried 变了，那是一拍新的，照常开新的交接。
        beat: reviewBeatOf({ evidenceId: evidence.id, verifier, retried: alreadyRetried, amendedAt: Number(room?.contractAmendedAt ?? 0) }),
      })
      // 复核请求送出即开始等待：预期事件是这位验收员的判定，不是“安静了”。
      openWait({
        store,
        roomId,
        kind: WAIT_KIND.review,
        stage: stageIndex,
        owner: verifier,
        ttlMs: WAIT_TTL_MS.review,
      })
    } catch (error) {
      nextRound.requests.delete(verifier)
      failures.push(`${verifierName}: ${error?.message ?? error}`)
      store.appendMessage(roomId, {
        kind: 'system',
        text: `没能把复核请求发给${verifierName}；待处理。`,
      })
    }
  }
  // 平台刚换了验收员副本（候选提交、探针补丁）：从这一份重新记底，
  // 否则下一位说话人收回合时会把平台的 checkout 当成验收员越界，误拦停整轮。
  if (nextRound.requests.size > 0) beginWriteGuard(store.readRoom(roomId) ?? room)
  // 只 @ 真正收到复核请求的验收员：先送，再投影。
  const requested = [...nextRound.requests.keys()]
  // 有验收员没送到时，从这一拍里删掉；检查点跟着更新，重启后不会把它当成还在看。
  session.sync?.()
  if (requested.length > 0) {
    appendHandoffProjection({
      store,
      roomId,
      room,
      from: senderId,
      targets: requested,
      message: to => handoffText.review({
        names: to.map(verifier => memberDisplayName(room, verifier)).join('、@'),
        stage: stepNumberAt(room.stages, stageIndex) ?? stageIndex + 1,
        title: sanitizeUntrusted(stage.title, 120),
      }),
      meta: {
        stage: stageIndex,
        reason: 'review',
        dedupeKey: `review:${stageIndex}:${evidence.id}:${requested.join(',')}`,
      },
    })
  }
  if (nextRound.requests.size === 0) {
    session.end()
    if (failures.length > 0) log.warn(`[lodge] 复核请求没有发出：${failures.join('；')}`)
    reject('conflict', '复核请求没能发出去；待处理。')
  }
  return { requested: true, stage: stageIndex, verifiers: [...nextRound.requests.keys()] }
}
