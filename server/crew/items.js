// 房间的展示投影：把现有事实归一成一条链上的 item。
// 结构化 item 读 room_event；messages 只补 talk。
import { denialTextOf } from '../../shared/denial-copy.js'

const PLATFORM = 'platform'

const memberOf = (room, id) => (
  (room?.members ?? []).find(member => member.id === id) ?? null
)

const actorOf = (room, id) => {
  if (id === 'you') return { actor: 'you', actorName: '你' }
  const member = memberOf(room, id)
  if (member !== null) return { actor: member.id, actorName: member.name ?? member.id }
  if (id === 'system') return { actor: PLATFORM, actorName: '平台' }
  return null
}

const stageOf = (room, stageIndex) => {
  if (!Number.isInteger(stageIndex)) return null
  return room?.stages?.[stageIndex] ?? null
}

const contractRevisionOf = (room, stageIndex) => {
  const stage = stageOf(room, stageIndex)
  if (Number.isInteger(stage?.contractRevision)) return stage.contractRevision
  const revision = room?.plan?.contract?.revision ?? room?.workRound?.plan?.contract?.revision
  return Number.isInteger(revision) ? revision : null
}

const item = ({
  room,
  id,
  kind,
  status,
  at = null,
  actor,
  actorName,
  from = null,
  to = null,
  stageIndex = null,
  attemptId = null,
  summary = '',
  detailRef = null,
  action = null,
  links = null,
  source = null,
  seq = 0,
  scope = null,
  contractRevision = undefined,
}) => {
  const stage = stageOf(room, stageIndex)
  return {
    id,
    kind,
    status,
    startedAt: at,
    updatedAt: at,
    completedAt: status === 'done' ? at : null,
    at,
    actor,
    actorName,
    ...(from === null ? {} : { from }),
    ...(to === null ? {} : { to }),
    stepId: stage?.stepId ?? null,
    stepTitle: stage?.title ?? null,
    goalId: room?.goalState?.id ?? room?.workRound?.goalId ?? room?.workRound?.id ?? null,
    attemptId,
    contractRevision: Number.isInteger(contractRevision)
      ? contractRevision
      : contractRevisionOf(room, stageIndex),
    summary,
    detailRef,
    action,
    links,
    source,
    ...(scope === null ? {} : { scope }),
    revision: room?.workRound?.planRevision ?? 1,
    seq,
  }
}

const stageIndex = message => (Number.isInteger(message?.meta?.stage) ? message.meta.stage : null)
const changedFiles = message => (
  Array.isArray(message?.meta?.changedFiles) ? message.meta.changedFiles.slice(0, 200) : []
)

// 主链只收有归属的 item；没有 actor 的聊天留在线程账本里，不进这里。
export const roomItemsOf = ({ room, messages = [], events = [], delivery = null } = {}) => {
  const items = []
  const round = room?.workRound ?? null
  const roundId = typeof round?.id === 'string' ? round.id : null
  const scopedEvents = (Array.isArray(events) ? events : []).filter(event => (
    event !== null && typeof event === 'object'
    && (event.roundId === null || event.roundId === undefined || roundId === null || event.roundId === roundId)
  ))
  const fromEvents = scopedEvents.length > 0
  const planner = (room?.members ?? []).find(member => (
    member.roleKind === 'planner' || member.role === 'lead'
  )) ?? null
  const hasPlanMessage = messages.some(message => message?.kind === 'plan')
  if (round?.plan !== null && round?.plan !== undefined && !hasPlanMessage) {
    const at = round.startedAt ?? null
    items.push(item({
      room,
      id: `plan:${round.id}`,
      kind: 'plan',
      status: 'done',
      at,
      actor: planner?.id ?? PLATFORM,
      actorName: planner?.name ?? '平台',
      summary: round.goal ?? room?.goal ?? '',
      detailRef: { kind: 'plan', id: round.id },
      source: { kind: 'plan', id: round.id },
      seq: 0,
    }))
  }

  for (const event of scopedEvents) {
    const payload = event.payload ?? {}
    const at = Number.isFinite(event.at) ? event.at : null
    if (event.type === 'handoff.message') {
      const from = typeof payload.from === 'string' ? payload.from : null
      const to = Array.isArray(payload.to)
        ? payload.to.filter(value => typeof value === 'string' && value !== '')
        : (typeof payload.to === 'string' && payload.to !== '' ? [payload.to] : [])
      if (from === null || to.length === 0) continue
      const actor = actorOf(room, from)
      if (actor === null) continue
      items.push(item({
        room,
        id: typeof payload.messageId === 'string' ? payload.messageId : event.id,
        kind: 'handoff',
        status: 'done',
        at,
        ...actor,
        from,
        to,
        stageIndex: Number.isInteger(payload.stage) ? payload.stage : null,
        summary: payload.text ?? '',
        source: { kind: 'event', id: event.id, type: event.type },
        seq: event.seq ?? 0,
      }))
      continue
    }
    if (event.type === 'evidence.recorded') {
      const actor = actorOf(room, payload.memberId)
      if (actor === null) continue
      const files = Array.isArray(payload.changedFiles) ? payload.changedFiles.slice(0, 200) : []
      items.push(item({
        room,
        id: typeof payload.id === 'string' ? payload.id : event.id,
        kind: 'work',
        status: 'done',
        at,
        ...actor,
        stageIndex: Number.isInteger(payload.stage) ? payload.stage : null,
        attemptId: typeof payload.assignmentId === 'string' ? payload.assignmentId : null,
        contractRevision: Number.isInteger(payload.contractRevision) ? payload.contractRevision : undefined,
        summary: payload.summary ?? '',
        detailRef: typeof payload.id === 'string' ? { kind: 'message', id: payload.id } : null,
        links: files.length === 0 ? null : { files },
        source: { kind: 'event', id: event.id, type: event.type },
        seq: event.seq ?? 0,
      }))
      continue
    }
    if (event.type === 'verdict.recorded') {
      const actor = actorOf(room, payload.verifier)
      if (actor === null) continue
      items.push(item({
        room,
        id: typeof payload.id === 'string' ? payload.id : event.id,
        kind: 'review',
        status: 'done',
        at,
        ...actor,
        stageIndex: Number.isInteger(payload.stage) ? payload.stage : null,
        attemptId: typeof payload.assignmentId === 'string' ? payload.assignmentId : null,
        contractRevision: Number.isInteger(payload.contractRevision) ? payload.contractRevision : undefined,
        summary: payload.reason ?? payload.judgment?.reason ?? '',
        detailRef: typeof payload.id === 'string' ? { kind: 'message', id: payload.id } : null,
        source: { kind: 'event', id: event.id, type: event.type },
        seq: event.seq ?? 0,
      }))
      continue
    }
    if (event.type === 'boundary.denied') {
      const actor = actorOf(room, payload.memberId) ?? { actor: PLATFORM, actorName: '平台' }
      const summary = payload.text
        || denialTextOf({ operation: payload.operation, target: payload.target })
      items.push(item({
        room,
        id: typeof payload.messageId === 'string' ? payload.messageId : event.id,
        kind: 'block',
        status: 'blocked',
        at,
        ...actor,
        summary,
        detailRef: typeof payload.messageId === 'string' ? { kind: 'message', id: payload.messageId } : null,
        source: { kind: 'event', id: event.id, type: event.type },
        seq: event.seq ?? 0,
      }))
    }
  }

  const sorted = [...messages].sort((a, b) => (
    (Number.isFinite(a?.seq) ? a.seq : 0) - (Number.isFinite(b?.seq) ? b.seq : 0)
    || (Number.isFinite(a?.ts) ? a.ts : 0) - (Number.isFinite(b?.ts) ? b.ts : 0)
  ))
  let lastSeq = 0
  for (const message of sorted) {
    if (Number.isFinite(message?.seq)) lastSeq = Math.max(lastSeq, message.seq)
    const meta = message?.meta ?? {}
    const stage = stageIndex(message)
    const at = Number.isFinite(message?.ts) ? message.ts : null
    const id = typeof message?.id === 'string' ? message.id : `message:${lastSeq}`

    if (message?.kind === 'plan') {
      const actor = actorOf(room, message.authorId)
      if (actor === null) continue
      items.push(item({
        room, id, kind: 'plan', status: 'done', at,
        ...actor, stageIndex: stage,
        summary: message.text ?? '',
        detailRef: { kind: 'message', id },
        source: { kind: 'message', id },
        seq: message.seq ?? 0,
      }))
      continue
    }

    if (message?.kind === 'system' && meta.kind === 'handoff') {
      if (fromEvents) continue
      const from = typeof meta.from === 'string' ? meta.from : null
      const to = Array.isArray(meta.to)
        ? meta.to.filter(value => typeof value === 'string' && value !== '')
        : (typeof meta.to === 'string' && meta.to !== '' ? [meta.to] : [])
      if (from === null || to.length === 0) continue
      const actor = actorOf(room, from)
      if (actor === null) continue
      items.push(item({
        room, id, kind: 'handoff', status: 'done', at,
        ...actor, from, to, stageIndex: stage,
        summary: message.text ?? '',
        source: { kind: 'message', id },
        seq: message.seq ?? 0,
      }))
      continue
    }

    if (message?.kind === 'evidence') {
      if (fromEvents || message.authorId === 'system') continue
      const actor = actorOf(room, message.authorId)
      if (actor === null) continue
      items.push(item({
        room, id, kind: 'work', status: 'done', at,
        ...actor, stageIndex: stage,
        attemptId: typeof meta.assignmentId === 'string' ? meta.assignmentId : null,
        summary: message.text ?? '',
        detailRef: { kind: 'message', id },
        links: changedFiles(message).length === 0 ? null : { files: changedFiles(message) },
        source: { kind: 'message', id },
        seq: message.seq ?? 0,
      }))
      continue
    }

    if (message?.kind === 'verdict') {
      if (fromEvents) continue
      const actor = actorOf(room, message.authorId)
      if (actor === null) continue
      items.push(item({
        room, id, kind: 'review', status: 'done', at,
        ...actor, stageIndex: stage,
        attemptId: typeof meta.assignmentId === 'string' ? meta.assignmentId : null,
        summary: message.text ?? '',
        detailRef: { kind: 'message', id },
        source: { kind: 'message', id },
        seq: message.seq ?? 0,
      }))
      continue
    }

    if (message?.kind === 'chat') {
      const actor = actorOf(room, message.authorId)
      if (actor === null) continue
      items.push(item({
        room, id, kind: 'talk', status: 'done', at,
        ...actor, stageIndex: stage,
        summary: message.text ?? '',
        source: { kind: 'message', id },
        seq: message.seq ?? 0,
      }))
      continue
    }

    if (message?.kind === 'system' && meta.kind === 'denial') {
      if (fromEvents) continue
      const actor = actorOf(room, message.authorId) ?? { actor: PLATFORM, actorName: '平台' }
      items.push(item({
        room, id, kind: 'block', status: 'blocked', at,
        ...actor, stageIndex: stage,
        summary: message.text ?? '',
        detailRef: { kind: 'message', id },
        source: { kind: 'message', id },
        seq: message.seq ?? 0,
      }))
    }
  }

  const decision = room?.pendingDecision ?? null
  if (decision?.status === 'open') {
    const actor = decision.source === 'planner' && planner !== null
      ? { actor: planner.id, actorName: planner.name }
      : { actor: PLATFORM, actorName: '平台' }
    items.push(item({
      room,
      id: decision.id,
      kind: 'decision',
      status: 'running',
      at: Number.isFinite(decision.askedAt) ? decision.askedAt : null,
      ...actor,
      summary: decision.question ?? '',
      detailRef: { kind: 'decision', id: decision.id },
      action: 'open-decision',
      source: { kind: 'decision', id: decision.id },
      seq: lastSeq + 1,
    }))
  }

  if (delivery !== null && delivery !== undefined) {
    const resultId = `result:${round?.id ?? room?.goalState?.id ?? 'goal'}`
    items.push(item({
      room,
      id: resultId,
      kind: 'result',
      status: 'done',
      at: Number.isFinite(round?.completedAt) ? round.completedAt : null,
      actor: PLATFORM,
      actorName: '平台',
      summary: delivery.name ?? delivery.goal ?? room?.goal ?? '',
      detailRef: { kind: 'delivery', id: resultId },
      source: { kind: 'delivery', id: resultId },
      seq: lastSeq + 2,
      scope: 'goal',
    }))
  }

  return items.sort((a, b) => (
    (a.revision ?? 0) - (b.revision ?? 0)
    || (a.at ?? 0) - (b.at ?? 0)
    || (a.seq ?? 0) - (b.seq ?? 0)
  ))
}
