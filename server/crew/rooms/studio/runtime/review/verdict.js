import { judgmentAnchorOf } from '../../../../../../shared/judgment.js'
import { acceptanceChecksOf } from '../../acceptance/acceptance-checks.js'
import { coverageNeedsOf } from '../../acceptance/coverage.js'
import { gateRefusalsOf, gateSubmissionOf } from '../../../../../../shared/gate.js'
import { sanitizeUntrusted } from '../../../../../../shared/untrusted-text.js'
import { memberOf } from '../../../../room-members.js'
import { memberDisplayName } from '../../../../members/labels.js'
import { closeAssignment } from '../../../../assignments.js'
import { contractRevisionOf } from '../../acceptance/verifiers.js'
import { lateReviewStillValid } from '../../acceptance/review-policy.js'
import { turnStartedAtOf } from '../../../../../../shared/turn-time.js'
import { verdictRetryPrompt } from '../../acceptance/review-prompts.js'
import { REVIEW_CHECKS } from './checks/index.js'
import { OWNER, ownerOfFacts, rejectionFactsOf } from './owners.js'
import { settleReview } from './settle.js'
import { decideVerdict, decideVerdictCheck } from '../../plan/verdict-decision.js'
import { roundGateOf } from '../../round-gate.js'
import { COMMAND_BY } from '../../../../../../shared/studio-commands.js'
import { WAIT_KIND, closeWait } from '../../../../waits.js'

// 证明没通过时给房间的话：带上干净副本里的真实失败原因，别只说“补证明”。
export const proofRejectionOf = pending => {
  const error = typeof pending?.proofError === 'string' ? pending.proofError : ''
  const failure = typeof pending?.proofFailure === 'string' ? pending.proofFailure : ''
  const detail = error !== '' ? error : (failure !== '' ? `证明入口在复核副本里跑红：${failure.slice(-600)}` : '')
  const advice = detail === ''
    ? ''
    : `\n${sanitizeUntrusted(detail, 800)}\n证明的辅助文件必须随交付走（例如 tools/），不要用 .lodge/、临时目录或工作区外的路径。`
  return `交付自带的证明在验收员的复核副本里没有跑绿，这一轮仍未通过；先让执行官在 submit_work 的 proof 字段补一条能重跑的证明。${advice}`
}

// 一位验收员的一回合收口：认出判定（工具或文本），过完 review/checks/ 里的规则，再把这一票落进房间。
// 规则本身在 checks/ 里，一条一个文件；这里只决定“这一票算不算数、算数之后交给谁”。
export const consumeVerdict = async ({
  store,
  roomId,
  session,
  turn,
  memberId,
  turnId,
  room,
  calls = [],
  runCommand,
  advanceStage = null,
  handoffTrigger,
  memberEnv = null,
  emit = null,
  queueWork = null,
}) => {
  // 新证据已经让旧复核作废时，忽略旧提示词触发的那一回合，等新回合的结论。
  if (session.takeStale(memberId, { startedAt: turnStartedAtOf({ turn }) })) return false
  const pending = session.requestOf(memberId)
  if (pending === undefined) return false
  const late = pending.expired === true
  if (late && !lateReviewStillValid({
    room: store.readRoom(roomId),
    messages: store.readMessages(roomId),
    pending,
  })) return false
  // 判定也过转移门：阶段已经不在、轮次已经结束的迟到判定不落库（晚到的有效判定除外）。
  if (!late) {
    const gate = roundGateOf({
      room: store.readRoom(roomId) ?? room,
      action: 'verdict.submit',
      stageIndex: pending.stage,
      by: COMMAND_BY.SYSTEM,
    })
    if (gate.ok !== true) return false
  }
  const gate = gateSubmissionOf(calls, {
    type: 'verdict',
    stage: pending.stage,
    evidenceId: pending.evidenceId,
    actorId: pending.verifier,
  })
  const textAnchor = gate === null ? judgmentAnchorOf('verdict', turn.reply) : null
  const refusals = gate === null ? gateRefusalsOf(calls, { type: 'verdict' }) : []
  const decision = decideVerdict({ room, pending, memberId, gate, textAnchor, refusals, reply: turn.reply })
  if (decision.action === 'nudge-refused') {
    pending.gateRefusedNudges = decision.count
    session.sync?.()
    // Phase 0 指标：复核因为哪一类被催、催了几次；只做诊断，不参与重放。
    store.appendEvent?.(roomId, 'review.nudged', {
      stage: pending.stage,
      verifier: memberId,
      flag: 'gate-refused',
      attempt: decision.count,
    })
    const clauses = coverageNeedsOf({
      room,
      stageIndex: pending.stage,
      acceptance: pending.acceptance,
    })
    void session.deliver(pending, verdictRetryPrompt({ clauses, refusals: decision.refusals })).catch(() => {})
    return true
  }
  if (decision.action === 'nudge-missing') {
    pending.verdictNudges = decision.count
    session.sync?.()
    store.appendEvent?.(roomId, 'review.nudged', {
      stage: pending.stage,
      verifier: memberId,
      flag: 'verdict-missing',
      attempt: decision.count,
    })
    const clauses = coverageNeedsOf({
      room,
      stageIndex: pending.stage,
      acceptance: pending.acceptance,
    })
    void session.deliver(pending, verdictRetryPrompt({ clauses })).catch(() => {})
    return true
  }
  if (decision.action === 'expire') {
    session.expire(pending, decision.text, decision.reason)
    return true
  }
  let judgment = decision.judgment
  // 一次复核要过的规则都在 review/checks/：一条一个文件，按顺序跑。
  // 这里只负责把结果翻译成房间行为——催一次，或者作废这一拍。
  for (const check of REVIEW_CHECKS) {
    const hit = await check({
      pending, judgment, calls, room, memberId, store, roomId, runCommand, proofRejectionOf,
    })
    if (hit === null) continue
    if (hit.replace !== undefined) {
      judgment = hit.replace
      continue
    }
    const next = decideVerdictCheck({ pending, hit })
    if (next.action === 'nudge') {
      pending[`${next.flag}Attempts`] = next.attempts
      pending[next.flag] = true
      session.sync?.()
      store.appendEvent?.(roomId, 'review.nudged', {
        stage: pending.stage,
        verifier: memberId,
        flag: next.flag,
        attempt: next.attempts,
      })
      void session.deliver(pending, next.nudge).catch(() => {})
      return true
    }
    let reason = next.reason
    if (hit.platformFault !== undefined) {
      const owner = ownerOfFacts(rejectionFactsOf({ platformFault: true }))
      reason = owner === OWNER.platform ? 'platform' : 'invalid'
    }
    session.expire(pending, next.text, reason)
    return true
  }
  const round = session.current()
  round.requests.delete(memberId)
  // 判定到了（哪怕是退回）：这位验收员的等待结束。
  closeWait({ store, roomId, kind: WAIT_KIND.review, stage: pending.stage, owner: pending.verifier ?? memberId })
  // 视觉的客观失败由平台检查（空白/纯色、尺寸）拒绝；好不好看由人判断，不在这里给验收员打分。
  const current = store.readRoom(roomId)
  const pass = judgment.decision === 'pass'
  // 只有真的有要求需要验收员核对时，空覆盖表才值得记一笔；整步都是人判视觉时它本来就没有覆盖物。
  const coverageRequired = coverageNeedsOf({
    room,
    stageIndex: pending.stage,
    acceptance: pending.acceptance,
  })
  const coverageMissing = pass && coverageRequired.length > 0 &&
    (Array.isArray(judgment.coverage) ? judgment.coverage.length : 0) === 0
  const independent = room?.independence === 'vendor'
  const name = memberDisplayName(room, memberId)
  const spec = memberOf(room, pending.verifier)
  const verdictMessage = store.appendMessage(roomId, {
    kind: 'verdict',
    authorId: pending.verifier,
    text: judgment.platformRejected
      ? judgment.reason
      : gate === null ? (turn.reply || '复核回合没有给出文字结论。') : (judgment.reason || '验收员通过工具提交了判定。'),
    meta: {
      pass,
      judgment,
      reason: judgment.platformRejected ? judgment.reason : gate === null ? (turn.reply ?? '') : judgment.reason,
      roleKind: 'verifier',
      verifierProfile: spec?.roleProfile ?? name,
      mode: 'bot',
      stage: pending.stage,
      evidenceId: pending.evidenceId,
      review: true,
      independent,
      verifier: pending.verifier,
      turnId,
      // 判定对着哪一版合同、履行的是哪份复核义务：审计链靠这两个 id 接上。
      // 用这一步自己的版本：契约只改部分阶段时，未受影响的阶段不能被写成新版本，否则复核状态会丢掉这一票。
      contractRevision: contractRevisionOf(current, pending.stage),
      obligationId: pending.assignment?.context?.obligationId ?? null,
      ...(Array.isArray(pending.proofReceiptIds) && pending.proofReceiptIds.length > 0
        ? { proofReceiptIds: pending.proofReceiptIds }
        : {}),
      simulated: false,
      // 平台跑过的契约检查留在判定上：签收时用它证明这次改动被绑定了，
      // 不再要求交付自带的 proof 单独完成这件事。
      ...(Array.isArray(pending.acceptance) && pending.acceptance.length > 0
        ? {
          acceptanceChecks: acceptanceChecksOf(pending.acceptance),
        }
        : {}),
      ...(coverageMissing ? { coverageMissing: true } : {}),
      ...(late ? { late: true } : {}),
    },
  })
  store.appendEvent(roomId, 'verdict.recorded', {
    id: verdictMessage.id,
    stage: pending.stage,
    verifier: pending.verifier,
    pass,
    reason: judgment.reason ?? '',
    judgment,
    evidenceId: pending.evidenceId ?? null,
    acceptanceChecks: Array.isArray(verdictMessage.meta?.acceptanceChecks) ? verdictMessage.meta.acceptanceChecks : [],
    ...(Array.isArray(verdictMessage.meta?.proofReceiptIds) && verdictMessage.meta.proofReceiptIds.length > 0
      ? { proofReceiptIds: verdictMessage.meta.proofReceiptIds }
      : {}),
    turnId,
    contractRevision: verdictMessage.meta?.contractRevision ?? null,
    independent,
  })
  if (late) {
    store.appendMessage(roomId, {
      kind: 'system',
      text: `${name} 的判定晚到了；这一步没变，按这条处理。`,
    })
  }
  if (coverageMissing) {
    store.appendMessage(roomId, {
      kind: 'system',
      text: `${name} 这次没有逐条说明核对过什么；只能按它写的话判定。`,
      meta: { kind: 'coverage', stage: pending.stage },
    })
  }
  store.appendEvent(roomId, 'verifier.verdict', { stage: pending.stage, verifier: pending.verifier, pass, independent, turnId, late })
  const reviewAssignment = store.readAssignments(roomId, { stage: pending.stage, limit: 500 })
    .filter(item => item.reason === 'review' && item.toMemberId === pending.verifier)
    .at(-1)
  if (reviewAssignment !== undefined) {
    closeAssignment(store, reviewAssignment.id, pass ? 'passed' : 'rejected')
  }
  if (pass) round.passed = (round.passed ?? 0) + 1
  else round.rejects = (round.rejects ?? 0) + 1
  // 判定计数和“这一位已经交过”一起落检查点；重启后不会重复算票。
  session.sync?.()

  return settleReview({
    store,
    roomId,
    session,
    room,
    pending,
    judgment,
    gate,
    turn,
    name,
    pass,
    verdictMessage,
    reviewAssignment,
    advanceStage,
    handoffTrigger,
    memberEnv,
    emit,
    queueWork,
  })
}
