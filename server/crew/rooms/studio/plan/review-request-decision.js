import { roomStatusOf } from '../../../../../shared/room-status.js'
import { COMMAND_BY } from '../../../../../shared/studio-commands.js'
import { roundGateOf } from '../round-gate.js'
import { CHECK_RED, CHECK_UNRUN } from '../acceptance/proofs.js'
import { reviewState, verifierIds } from '../acceptance/verifiers.js'
import { claimsOf } from '../acceptance/claims.js'
import { REVIEW_STATE } from '../../../../../shared/states.js'
import { verdictPassed } from '../../../../../shared/judgment.js'

// 发起复核前先判断：现在能不能开、谁该看、要不要先让执行官补认领/补检查。
// 建副本、跑检查、写 gate context、发消息由 runtime/review/request 执行。
export const decideReviewRequest = ({
  room,
  stageIndex,
  messages = [],
  evidenceLedger = null,
  recheck = false,
  reusePass = false,
} = {}) => {
  const gate = roundGateOf({
    room: { ...room, state: roomStatusOf(room) },
    action: 'review.verify',
    by: COMMAND_BY.YOU,
    stageIndex,
  })
  if (gate.ok !== true) return { ok: false, code: gate.code, text: gate.text }
  const stage = room?.stages?.[stageIndex]
  const outcome = reviewState({ room, evidence: evidenceLedger, messages, stageIndex })
  if (outcome.state === 'pass' && reusePass !== true) {
    return { ok: false, code: 'conflict', text: '本阶段验收员已经全部通过' }
  }
  if (outcome.state === 'reject' && recheck !== true) {
    return { ok: false, code: 'conflict', text: '验收退了；先重做再检查一次' }
  }
  const ids = verifierIds(room)
  if (ids.length === 0) return { ok: false, code: 'conflict', text: '房间没有验收员' }
  const evidence = outcome.evidence
  if (evidence === undefined || evidence === null) {
    return { ok: false, code: 'conflict', text: '还没有这一步的结果' }
  }
  const targets = recheck ? ids : (outcome.state === REVIEW_STATE.pending ? outcome.missing : ids)
  if (targets.length === 0) return { ok: false, code: 'conflict', text: '所有验收员都已回报' }
  return {
    ok: true,
    stage,
    outcome,
    ids,
    evidence,
    targets,
    blind: room.orchestration === 'critique' || stage?.kind !== 'decision',
  }
}

// 这一拍复核的验收员在发起时固定：同一份证据的补发沿用固定组，只找还没回报的人；
// 换了证据或人要求再验一次就是新的一拍，按当前成员重新固定、票数从零开始。
// 成员后来加入只影响下一拍；中途被移除的人不再占这一拍的票。
export const decideReviewerSet = ({
  ids = [],
  stored = [],
  reviewEvidenceId = '',
  evidenceId = '',
  recheck = false,
  verdicts = [],
} = {}) => {
  const sameEvidence = recheck !== true && evidenceId !== '' && reviewEvidenceId === evidenceId
  const fixed = sameEvidence
    ? (Array.isArray(stored) && stored.length > 0
      ? stored.filter(id => ids.includes(id))
      : [...ids])
    : [...ids]
  const priorVerdicts = sameEvidence ? (Array.isArray(verdicts) ? verdicts : []) : []
  return {
    sameEvidence,
    fixed,
    priorVerdicts,
    targets: sameEvidence
      ? fixed.filter(id => !priorVerdicts.some(verdict => verdict?.authorId === id))
      : fixed,
  }
}

export const decideClaimNudge = ({
  room,
  stage,
  stageIndex,
  messages = [],
  unchecked = [],
  workers = [],
} = {}) => {
  const claims = claimsOf({ messages, stage, stageIndex })
  const missingClaims = claims.used ? claims.unclaimed : []
  const nudges = Number(room.claimNudges?.[stageIndex] ?? 0)
  // 认领和检查都只催一次：补交是让执行官补一次的机会，不是无限循环的条件。
  // 催过还不全，就照常复核，由验收员按工作本身判——交回的形状替代不了判定。
  if ((unchecked.length > 0 || missingClaims.length > 0) && nudges < 1) {
    const assignees = (Array.isArray(stage?.assignees) ? stage.assignees : []).filter(id => workers.includes(id))
    const targets = assignees.length > 0 ? assignees : workers
    if (targets.length > 0) {
      return {
        action: 'nudge',
        targets,
        missingClaims,
        unchecked,
        count: nudges + 1,
      }
    }
  }
  return { action: 'none' }
}

export const decideReviewRound = ({
  ids = [],
  outcome,
  stageIndex = 0,
  recheck = false,
  evidence,
  retried = false,
  roomRetried = null,
  attempts = [],
  targets = [],
} = {}) => {
  const alreadyRetried = retried === true || (
    roomRetried?.evidenceId === evidence.id && roomRetried.retried === true
  )
  return {
    alreadyRetried,
    nextRound: {
      stage: stageIndex,
      evidenceId: evidence.id,
      total: ids.length,
      required: ids.length,
      passed: recheck ? 0 : (outcome?.verdicts ?? []).filter(verdictPassed).length,
      rejects: recheck ? 0 : (outcome?.verdicts ?? []).filter(item => !verdictPassed(item)).length,
      requests: new Map(),
      attempts: Array.isArray(attempts) ? attempts : [],
      retried: alreadyRetried,
    },
    targets,
  }
}

export const decideAcceptanceOutcome = ({
  acceptance = [],
  reusePass = false,
  stageIndex,
  evidence,
  messages = [],
} = {}) => {
  const red = acceptance.filter(CHECK_RED)
  const unrun = acceptance.filter(CHECK_UNRUN)
  if (unrun.length > 0 && red.length === 0) return { action: 'platform-stalled', unrun, red }
  if (red.length > 0) return { action: 'red-check', unrun, red }
  if (reusePass && acceptance.length > 0 && red.length === 0) {
    const prior = [...messages].reverse().find(message => (
      message.kind === 'verdict' &&
      (message.meta?.stage ?? 0) === stageIndex &&
      message.meta?.pass === true &&
      message.meta?.evidenceId === evidence.id
    ))
    if (prior !== undefined) return { action: 'reuse', prior }
  }
  return { action: 'proceed', unrun, red }
}
