import { reject } from '../../../../../result.js'
import { workspaceOf } from '../../workspace.js'
import { taskPackageOf } from '../../../../../task-package.js'
import { uncheckedOutcomesOf } from '../../acceptance-checks.js'
import { decideClaimNudge, decideReviewerSet, decideReviewRequest } from '../../../plan/review-request-decision.js'
import { workerIds } from '../../../../../room-members.js'
import { applyRoundEvents } from '../../../../../rounds/command.js'
import { requestProofSupplement } from '../supplement.js'
import { missingTurnFactsOf } from '../../../plan/turn-facts.js'
import { holdForMissingFacts } from '../../facts-gate.js'
import { INTERNAL_PROMPT_MARKER } from '../../../../../internal-prompts.js'

// 一轮复核能不能开、谁来验：准入、补交催问、旧轮处理、固定验收员、缺事实闸门。
// 这里只决定“这一轮从什么状态开始”；跑检查、发请求分别是 request.js 和 dispatch。
export const prepareReviewRound = async ({
  store,
  roomId,
  session,
  stageIndex,
  refreshCapabilities = null,
  recheck = false,
  sendToMember = null,
}) => {
  const storedRoom = store.readRoom(roomId)
  // 复核也是这一轮的一拍：先对一次基座能力，再建任务包和 gate-context。
  const room = typeof refreshCapabilities === 'function'
    ? (await refreshCapabilities(storedRoom)) ?? storedRoom
    : storedRoom
  const messages = store.readMessages(roomId)
  const events = typeof store.readEvents === 'function' ? store.readEvents(roomId, 5000) : []
  const decision = decideReviewRequest({
    room,
    stageIndex,
    messages,
    evidenceLedger: store.readEvidence?.(roomId),
    recheck,
  })
  if (decision.ok !== true) reject(decision.code, decision.text)
  const { stage, outcome, ids, evidence, blind } = decision
  let targets = decision.targets
  // 验收检查、证明重跑、反例和补交引用同一份任务内容；这一拍只算一次。
  const receiptTask = taskPackageOf({ room, messages, stage, stageIndex })
  // 执行官要认领这一步的每一条要求，并给每条 evidence 要求一条检查：
  // 平台做集合对账，不靠验收员从整段 diff 反推“做没做、凭什么算做到”。
  // 第一次缺：把结果退回给执行官补齐（或说清为什么没做）；补过还不全，就照常复核，
  // 由验收员按工作本身判——交回的形状替代不了判定。
  const unchecked = uncheckedOutcomesOf({ messages, room, stageIndex })
  const nudge = decideClaimNudge({
    room,
    stage,
    stageIndex,
    messages,
    unchecked,
    workers: workerIds(room),
  })
  if (nudge.action === 'nudge' && typeof sendToMember === 'function') {
    const missed = nudge.missingClaims
    const uncheckedIds = nudge.unchecked
    const preamble = [
      ...(missed.length === 0 ? [] : [`这一步还有要求没被认领：${missed.join('、')}；`]),
      ...(uncheckedIds.length === 0 ? [] : [`这几条要求还没有检查：${uncheckedIds.join('、')}；`]),
    ].join('')
    // 补交也是一次交给引擎的活：目标、契约版本、验收和交付都要在；缺了只能让它猜。
    // 先核对再记账：发不出去的补交不能把“已经催过一次”的额度用掉。
    const supplementFacts = missingTurnFactsOf('supplement', {
      package: receiptTask,
      stageIndex,
      evidence,
      room,
      messages,
    })
    if (supplementFacts.missing.length > 0) {
      holdForMissingFacts({
        store,
        roomId,
        kind: 'supplement',
        stage: stageIndex,
        missing: supplementFacts.missing,
        prefix: '补交',
        extra: { evidenceId: evidence.id },
      })
      return { ok: false, result: { requested: false, stage: stageIndex, reason: 'facts-missing' } }
    }
    // 先把账记上，再真的送出去；送没送到决定这条系统消息怎么说。
    applyRoundEvents({
      store,
      roomId,
      events: [{
        type: 'review.claims_missing',
        payload: { stage: stageIndex, count: nudge.count, unclaimed: missed, unchecked: uncheckedIds },
      }],
    })
    const text = [
      ...(missed.length === 0 ? [] : [`这一步交回的结果没有认领全部契约要求：${missed.join('、')}。做到的那几条，在 lodge_gate_submit_work 的 outcomes 里写上契约 id。`]),
      ...(uncheckedIds.length === 0 ? [] : [`这几条要求还没有检查：${uncheckedIds.join('、')}。把它们写进 submit_work 的 proof.steps，用 outcomes 标出证明的是哪条要求；平台在交付副本里跑。`]),
      '确实没做到的，说明卡在哪，不要硬认领，也不要硬凑检查。',
      INTERNAL_PROMPT_MARKER,
    ].join('\n')
    const supplement = await requestProofSupplement({
      store,
      roomId,
      stageIndex,
      targets: nudge.targets,
      text,
      send: (memberId, body) => sendToMember(memberId, body, { intent: 'rework' }),
    })
    const delivered = supplement.delivered
    store.appendMessage(roomId, {
      kind: 'system',
      text: delivered === nudge.targets.length
        ? `${preamble}已让执行官补交。`
        : delivered > 0
          ? `${preamble}已让 ${delivered}/${nudge.targets.length} 位执行官补交，其余的没送到。`
          : `${preamble}文书没送到执行官；下一步等重试。`,
    })
    return {
      ok: false,
      result: { requested: false, stage: stageIndex, reason: 'handoff', unclaimed: missed, unchecked: uncheckedIds },
    }
  }
  // 上一轮已经收完（到最后一位也没凑够）：直接放下，不用重开。
  if (session.current() !== null && session.current().finished === true) session.dropRound()
  if (session.current() !== null) {
    const previous = session.current()
    if (previous.evidenceId === evidence.id) reject('conflict', '上一次复核还没有结束')
    session.dropRound()
    store.appendEvent(roomId, 'review.restarted', {
      stage: stageIndex,
      from: previous.evidenceId,
      to: evidence.id,
    })
  }
  // 这一拍复核的验收员固定在同一份证据上：补发只找还没回报的那几位，
  // 不把固定组换成“还没回报的子集”，否则后来加入的成员永远凑不齐这一轮。
  // 换了证据或人要求再验一次，就是新的一拍：按当前成员重新固定，票数从零开始。
  const reviewerSet = decideReviewerSet({
    ids,
    stored: stage?.reviewers,
    reviewEvidenceId: stage?.reviewEvidenceId,
    evidenceId: evidence.id,
    recheck,
    verdicts: outcome.verdicts,
  })
  const { fixed, targets: roundTargets, sameEvidence } = reviewerSet
  targets = roundTargets
  if (targets.length === 0) reject('conflict', '所有验收员都已回报')

  const meta = evidence.meta
  const reviewWorkspace = workspaceOf(room)
  const reviewBranch = typeof room.branch === 'string' && room.branch !== '' ? room.branch : room.primaryBranch
  // 复核副本指向的是候选提交；契约检查也跑在这一份上，验收员看到的和平台判的是同一份。
  const reviewRef = typeof meta.candidate === 'string' && meta.candidate !== '' ? meta.candidate : reviewBranch
  // 普通目录没有分支，但仍要从执行官的工作副本刷新复核副本；git 没分支时才不碰。
  const canRefreshCopy = typeof reviewWorkspace.refreshReviewCopy === 'function' &&
    ((typeof reviewBranch === 'string' && reviewBranch !== '') ||
      reviewWorkspace.capabilities?.().vcs !== 'git')
  // 复核这一拍缺事实就不发：验收员看不到交付/契约版本时，只能猜。
  const reviewFacts = missingTurnFactsOf('review', {
    package: receiptTask,
    stageIndex,
    evidence,
    room,
    messages,
  })
  if (reviewFacts.missing.length > 0) {
    holdForMissingFacts({
      store,
      roomId,
      kind: 'review',
      stage: stageIndex,
      missing: reviewFacts.missing,
      prefix: '复核',
      extra: { evidenceId: evidence.id },
    })
    return { ok: false, result: { requested: false, stage: stageIndex, reason: 'facts-missing' } }
  }
  // 验收员先看交付自检的收据；复核副本上的重跑是后一步，不能混进来。
  const selfCheckReceipts = events
    .filter(event => (
      event?.type === 'check.receipt' &&
      event.payload?.deliveryId === evidence.id &&
      event.payload?.phase === 'self-check'
    ))
    .map(event => event.payload)

  return {
    ok: true,
    round: {
      room,
      messages,
      stage,
      outcome,
      ids,
      evidence,
      blind,
      targets,
      fixed,
      sameEvidence,
      meta,
      reviewWorkspace,
      reviewRef,
      canRefreshCopy,
      receiptTask,
      unchecked,
      selfCheckReceipts,
    },
  }
}
