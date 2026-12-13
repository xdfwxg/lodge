import { leadMemberOf, workerIds } from '../../../../room-members.js'
import { testChangeDiffOf } from '../../../../protected-files.js'
import { contractRelaysUsedOf } from './rework-budget.js'
import { reworkPendingOf } from '../../plan/rework-pending.js'
import { relayAfterVerdict } from '../../delivery/relay.js'
import { OWNER, ownerOfFacts, rejectionFactsOf } from './owners.js'
import { standardEditAccepted } from './settle-helpers.js'

// 一次复核收口需要的只读事实：读一次 events / messages，后面所有分路只看这份结果。
// 判断本身仍归已有表：decideSettlement、rejectionFactsOf、ownerOfFacts、relayAfterVerdict。
export const reviewFactsOf = ({
  store,
  roomId,
  room,
  pending,
  judgment,
  gate,
  turn,
  pass,
  round,
  decision,
}) => {
  const messages = typeof store.readMessages === 'function' ? (store.readMessages(roomId) ?? []) : []
  const events = typeof store.readEvents === 'function' ? store.readEvents(roomId, 5000) : []
  const stage = room.stages?.[pending.stage] ?? null
  const reachedQuorum = decision.reachedQuorum === true
  const verifierRejected = (round.rejects ?? 0) > 0

  // 契约自己的问题先算出来：验收员已经指出契约矛盾/缺口时，测试改动只是症状。
  const gaps = (Array.isArray(judgment?.coverageGaps) ? judgment.coverageGaps : [])
    .filter(gap => gap !== null && typeof gap === 'object')
  const conflicts = (Array.isArray(judgment?.contractConflicts) ? judgment.contractConflicts : [])
    .filter(item => item !== null && typeof item === 'object')
  const contractProblem = conflicts.length > 0 || gaps.length > 0

  // 既有测试是判分标准：改了它，平台不按普通交付收口。
  const editedTests = Array.isArray(pending.existingTestChanges) ? pending.existingTestChanges : []
  const testFingerprint = String(pending.testChangeFingerprint ?? '')
  const evidenceMessage = messages.find(message => message?.id === pending.evidenceId) ?? null
  const testDiff = editedTests.length === 0
    ? ''
    : testChangeDiffOf({ files: editedTests, diff: evidenceMessage?.meta?.diff ?? '' })

  // 验收员明确说“判不了”：不把不确定当通过，也不退给执行官重做。
  const clauseJudgments = Array.isArray(judgment?.judgments) ? judgment.judgments : []
  const uncertainties = clauseJudgments
    .filter(item => item?.decision === 'uncertain' && typeof item?.clauseId === 'string' && item.clauseId !== '')
    .map(item => ({ clauseId: item.clauseId, why: String(item.evidence ?? '').slice(0, 300) }))
  const passedWithUncertain = pass === true &&
    uncertainties.length > 0 &&
    !clauseJudgments.some(item => item?.decision === 'fail')

  const leadRaw = leadMemberOf(room)?.id
  const lead = typeof leadRaw === 'string' && leadRaw !== '' ? leadRaw : null
  const accepted = standardEditAccepted({
    events,
    stage: pending.stage,
    fingerprint: testFingerprint,
    contractRevision: room.plan?.contract?.revision ?? 0,
  })
  const standardEditNeedsDecision = !contractProblem &&
    editedTests.length > 0 &&
    (reachedQuorum || verifierRejected) &&
    !accepted &&
    lead !== null

  // 退回路径的事实：平台改判过的用平台理由；用模型原文会把“通过”当退回意见。
  const platformRejected = typeof judgment.platformRejected === 'string' ? judgment.platformRejected : ''
  const platformReason = platformRejected !== ''
  const reason = String(
    platformReason
      ? judgment.reason
      : gate === null ? (turn.reply ?? '') : judgment.reason,
  ).trim().slice(0, platformReason ? 1500 : 300)
  const findingFailed = (Array.isArray(judgment?.findings) ? judgment.findings : [])
    .some(item => (
      (item?.severity === 'blocker' || item?.severity === 'major') &&
      typeof item?.check === 'string' && item.check.trim() !== ''
    ))
  const judgmentFailed = clauseJudgments
    .some(item => item?.decision === 'fail') || findingFailed
  const checkRed = (Array.isArray(pending.acceptance) ? pending.acceptance : [])
    .some(item => item?.status === 'failed')

  const targets = (Array.isArray(stage?.assignees) ? stage.assignees : [])
    .filter(id => workerIds(room).includes(id))
  const workers = targets.length > 0 ? targets : workerIds(room)
  const reworksUsed = messages.filter(message => (
    message.kind === 'rework' && (message.meta?.stage ?? 0) === pending.stage
  )).length
  const relay = relayAfterVerdict({
    pass: false,
    reworksUsed,
    mergeConflict: room.mergeConflict?.stage === pending.stage,
    targets: workers,
  })
  const rejectFacts = rejectionFactsOf({
    platformRejected,
    redAcceptance: checkRed,
    judgmentFailed,
    gapCount: gaps.length,
    conflictCount: conflicts.length,
    relay: relay.kind,
  })
  const owner = rejectFacts.length === 0
    ? (relay.kind === 'rework' ? OWNER.executor : OWNER.planner)
    : ownerOfFacts(rejectFacts)
  const contractRelay = owner === OWNER.planner &&
    (rejectFacts.includes('coverage-gap') || rejectFacts.includes('contract-conflict'))
  const contractRelaysUsed = contractRelaysUsedOf({ events, stage: pending.stage })
  const reworkPending = reworkPendingOf({ messages, stageIndex: pending.stage })

  return {
    messages,
    events,
    stage,
    stageTitle: stage?.title ?? '',
    reachedQuorum,
    verifierRejected,
    later: decision.later,
    autoDeliver: decision.autoDeliver,
    gaps,
    conflicts,
    contractProblem,
    editedTests,
    testFingerprint,
    testDiff,
    uncertainties,
    passedWithUncertain,
    lead,
    standardEditNeedsDecision,
    platformRejected,
    platformReason,
    reason,
    judgmentFailed,
    checkRed,
    targets,
    workers,
    reworksUsed,
    relay,
    rejectFacts,
    owner,
    contractRelay,
    contractRelaysUsed,
    reworkPending,
  }
}
