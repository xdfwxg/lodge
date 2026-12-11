import { join } from 'node:path'
import { persistenceKind } from '../../../service-policy.js'
import { currentVerdictOf } from '../../../../../shared/attempt.js'
import { ROUND_STATUS, STAGE_STATE } from '../../../../../shared/states.js'
import { isClosedAssignment } from '../../../assignments.js'
import { contractRevisionOf, resultEvidenceFor } from '../acceptance/verifiers.js'
import { currentReceiptsOf, verificationObligationsOf } from '../acceptance/verification-obligations.js'

// 收口只回答两件事：这一步能不能收、收口要产生哪些效果。
// 这里不读库、不写文件、不发消息；runtime 按返回的 effect 列表执行。
const openOf = assignments => (assignments ?? []).filter(assignment => !isClosedAssignment(assignment))

const stagePassed = (room, assignment) => room.stages?.[assignment.stageIndex]?.state === STAGE_STATE.passed

const message = (text, meta = null) => ({ kind: 'system', text, ...(meta === null ? {} : { meta }) })

// 交付前置条件：每条合同要求都要落到某个阶段，并且那个阶段有通过的判定。
// 缺口只描述事实；完成入口说人话，完成后守卫说诊断话。
const deliveryClauseGaps = (room, messages = []) => {
  const stages = Array.isArray(room?.stages) ? room.stages : []
  const outcomes = Array.isArray(room?.plan?.contract?.outcomes) ? room.plan.contract.outcomes : []
  // 每个阶段只算一次：重做线之后、绑定最新结果的那条判定。
  const passed = new Map()
  const stagePassed = index => {
    if (!passed.has(index)) passed.set(index, currentVerdictOf(messages, index).passed === true)
    return passed.get(index)
  }
  const out = []
  for (const outcome of outcomes) {
    const statement = typeof outcome.statement === 'string' && outcome.statement.trim() !== ''
      ? outcome.statement.trim()
      : String(outcome.id ?? '')
    const owners = stages
      .map((stage, index) => (Array.isArray(stage?.clauseIds) && stage.clauseIds.includes(outcome.id) ? index : null))
      .filter(index => index !== null)
    if (owners.length === 0) {
      out.push({ clauseId: outcome.id, statement, reason: 'unassigned' })
      continue
    }
    if (!owners.some(stagePassed)) {
      out.push({ clauseId: outcome.id, statement, reason: 'unverified' })
    }
  }
  return out
}

// 完成后守卫的诊断文案：说清是哪条、缺什么。
export const deliveryClauseViolations = (room, messages = []) => deliveryClauseGaps(room, messages)
  .map(gap => (gap.reason === 'unassigned'
    ? `交付时契约要求 ${gap.clauseId} 没有落到任何阶段`
    : `交付时契约要求 ${gap.clauseId} 没有通过的判定`))

// 这份交付已经产生过收据的阶段：有收据就说明机器验证已经介入，
// 没绑住的要求不能靠一张判定绕过。没有收据的老交付仍按判定走。
const receiptStagesOf = ({ room, messages, events }) => {
  const stages = Array.isArray(room?.stages) ? room.stages : []
  const flagged = new Set()
  for (let index = 0; index < stages.length; index += 1) {
    if (stages[index]?.kind !== 'deliverable') continue
    const result = resultEvidenceFor(room, null, messages, index)
    if (result === undefined || result === null) continue
    const receipts = currentReceiptsOf({
      events,
      result,
      stageRevision: contractRevisionOf(room, index),
    })
    if (receipts.length > 0) flagged.add(index)
  }
  return flagged
}

// 完成门：账本里已经指名判掉的要求不许收口；这份交付已经有收据时，机器要求必须都有绑定的收据。
// 人放行过的阶段按人的决定走（人只事后否决，不让系统替人再挡一次）。
const ledgerGaps = ({ room, messages = [], events = [] }) => {
  const { obligations } = verificationObligationsOf({ room, messages, events })
  const receiptStages = receiptStagesOf({ room, messages, events })
  const released = new Set((Array.isArray(room?.stages) ? room.stages : [])
    .map((_, index) => index)
    .filter(index => currentVerdictOf(messages, index).released === true))
  const seen = new Set()
  const out = []
  for (const item of obligations) {
    if (released.has(item.stage)) continue
    const rejected = item.state === 'rejected'
    const unbound = item.verification === 'machine' &&
      receiptStages.has(item.stage) &&
      item.state !== 'verified'
    if (!rejected && !unbound) continue
    const key = `${item.clauseId ?? ''}:${item.stage}:${rejected ? 'rejected' : 'unbound'}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      clauseId: item.clauseId,
      label: item.label ?? item.clauseId ?? '',
      reason: rejected ? 'rejected' : 'unbound',
    })
  }
  return out
}

const conclusionOf = room => ({
  kind: 'conclusion',
  authorId: 'system',
  text: `已交付：${room.goal}`,
  meta: { stages: room.stages.length, roundId: room.workRound?.id ?? null },
})

// 第一次判断：能否收口，哪些交接要先关，哪些消息要先写。
export const decideComplete = ({
  room,
  assignments = [],
  messages = [],
  events = [],
  capabilities = null,
  roomRoot = '',
  completedAt = 0,
} = {}) => {
  const round = room?.workRound ?? null
  if (round?.status === ROUND_STATUS.completed) return { action: 'return' }
  if (round === null) {
    return { action: 'blocked', closeAssignments: [], messages: [message('这一轮没有轮次记录，先停下了。')] }
  }

  const open = openOf(assignments)
  const closeAssignments = []
  for (const summary of open.filter(assignment => assignment.reason === 'summary')) {
    closeAssignments.push({ id: summary.id, reason: 'passed' })
  }
  for (const stale of open.filter(assignment => assignment.reason !== 'summary' && stagePassed(room, assignment))) {
    closeAssignments.push({ id: stale.id, reason: 'passed' })
  }
  const remaining = open.filter(assignment => (
    assignment.reason !== 'summary' &&
    !stagePassed(room, assignment) &&
    !closeAssignments.some(item => item.id === assignment.id)
  ))
  if (remaining.length > 0) {
    return {
      action: 'blocked',
      closeAssignments,
      messages: [message('还有交接没有收口，这一轮先不能结束。')],
    }
  }

  const startedAt = Number.isFinite(round.stages?.[0]?.activatedAt) ? round.stages[0].activatedAt : null
  const alreadyConcluded = messages.some(item => (
    item.kind === 'conclusion' &&
    (item.meta?.roundId === round.id ||
      (startedAt !== null && typeof item.ts === 'number' && item.ts >= startedAt))
  ))
  const conclusion = alreadyConcluded ? null : conclusionOf(room)

  if (room.demo === true) {
    return {
      action: 'demo',
      closeAssignments,
      conclusion,
      events: alreadyConcluded ? [] : [{ type: 'room.conclusion', payload: { stages: room.stages.length } }],
      messages: [message('示例房间 · 不写结论文件，也不生成版本记录')],
    }
  }

  // 合同要求缺判定时停在原地：不关交接、不写结论、不收口；说清差哪条，用界面上的词。
  const clauseGaps = deliveryClauseGaps(room, messages)
  if (clauseGaps.length > 0) {
    return {
      action: 'blocked',
      closeAssignments: [],
      messages: clauseGaps.slice(0, 3).map(gap => message(
        `这一轮还不能交付：合同要求「${gap.statement}」${
          gap.reason === 'unassigned' ? '还没有安排到任何一步' : '还没有通过检查'
        }。`,
      )),
    }
  }

  // 判定说通过、账本里却有指名反证（收据红了、逐条判不过，或机器要求没绑住）：
  // 同一件事不能两张脸，先停在原地。人放行过的阶段不在这里重复挡。
  const ledger = ledgerGaps({ room, messages, events })
  if (ledger.length > 0) {
    return {
      action: 'blocked',
      closeAssignments: [],
      messages: ledger.slice(0, 3).map(gap => message(
        gap.reason === 'rejected'
          ? `这一轮还不能交付：要求「${gap.label}」还没有通过检查。`
          : `这一轮还不能交付：要求「${gap.label}」的检查还没有绑住这次改动。`,
      )),
    }
  }

  const delivered = messages.flatMap(item => [
    ...(item.meta?.artifacts ?? []).map(artifact => artifact.path).filter(Boolean),
    ...(item.meta?.changedFiles ?? []).map(file => join(roomRoot, file)),
  ])
  const persistence = capabilities === null ? 'unavailable' : persistenceKind(capabilities)
  return {
    action: 'finish',
    closeAssignments,
    conclusion,
    alreadyConcluded,
    persistence,
    delivered,
    round,
    completedAt,
  }
}

// 第二次判断：持久化结果回来之后，收口的消息、事件和 patch 长什么样。
export const decideFinish = ({
  decision,
  capabilities = null,
  committed = false,
  commitHash = null,
} = {}) => {
  const persistence = decision?.persistence ?? 'unavailable'
  const events = []
  const messages = []
  if (persistence !== 'commit') {
    events.push({
      type: 'room.commit',
      payload: {
        status: persistence === 'archive' ? 'archive' : 'unavailable',
        vcs: capabilities?.vcs ?? 'none',
      },
    })
  } else {
    events.push({ type: 'room.commit', payload: { status: committed ? 'done' : 'failed', vcs: capabilities?.vcs } })
    if (!committed) {
      messages.push(message(
        capabilities?.vcs === 'git'
          ? '版本没能保存，详情在服务端日志'
          : '交付记录没能归档，详见服务端日志',
      ))
    }
  }
  const completedCommit = committed && capabilities?.commit === true ? commitHash : null
  const completion = {
    goal: decision.round.goal,
    stages: (decision.round.stages ?? []).map(stage => ({ title: stage.title, kind: stage.kind, state: stage.state })),
    decisions: (decision.round.decisions ?? []).map(item => item.chosen ?? item.answer ?? '').filter(Boolean),
    constraints: (decision.round.constraints ?? []).slice(0, 6),
    completedAt: decision.completedAt,
    completedCommit,
  }
  return {
    events,
    messages,
    completion,
    message: decision.conclusion,
    finish: {
      roomId: decision.round.roomId ?? null,
      roundId: decision.round.id,
      status: ROUND_STATUS.completed,
      patch: { completedAt: decision.completedAt, completedCommit, completion },
      eventType: 'round.completed',
      eventPayload: { stages: decision.round.stages?.length ?? 0 },
      // 重开后的再次收口是新的一次交付，不是上一次的重放：幂等键按会话 epoch 区分。
      idempotencyKey: `round-complete:${decision.round.id}:e${Number(decision.round.sessionEpoch ?? 0)}`,
    },
  }
}
