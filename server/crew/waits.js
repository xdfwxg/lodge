// 房间在等什么、等谁、等到什么时候：一份事实，监督面和人卡、评测都读它。
// 人卡（决策/问题/审批）本身就是等待事实，不另写一份；这里给复核与派发补上。
import { ROOM_STATE, STAGE_STATE } from '../../shared/states.js'
import { memberDisplayName } from './members/labels.js'
import { applyRoundEvents } from './rounds/command.js'

export const WAIT_KIND = Object.freeze({
  review: 'review',
  dispatch: 'dispatch',
  decision: 'decision',
  question: 'question',
  approval: 'approval',
})

export const WAIT_EXPECTED = Object.freeze({
  review: 'review.verdict',
  dispatch: 'work.submitted',
  decision: 'decision.answer',
  question: 'question.answer',
  approval: 'approval.answer',
})

// 等待的期限只用于“把停住说出来”，不用于自动停或自动重试。
// 比一整个回合预算（30 分钟）宽一点，给复核催问和一次重派留余量。
export const WAIT_TTL_MS = Object.freeze({
  review: 45 * 60_000,
  dispatch: 45 * 60_000,
})

export const waitKeyOf = ({ kind, stage = null, owner = null }) => `${kind}:${stage ?? ''}:${owner ?? ''}`

export const waitsOf = room => (
  Array.isArray(room?.workRound?.waits) ? room.workRound.waits : []
)

// 只看还在等的：阶段已经不是 active 的旧等待不参与判断（轮次收口时会整批清掉）。
export const activeWaitsOf = (room, now = Date.now()) => {
  const stages = Array.isArray(room?.stages) ? room.stages : []
  return waitsOf(room).filter(wait => {
    if (wait === null || typeof wait !== 'object') return false
    if (wait.expiredAt !== undefined && wait.expiredAt !== null) return false
    if (wait.stage === null || wait.stage === undefined) return true
    return stages[wait.stage]?.state === STAGE_STATE.active
  }).map(wait => ({
    ...wait,
    overdue: Number.isFinite(wait.deadline) && now >= wait.deadline,
  }))
}

const labelOf = (room, wait) => {
  switch (wait.kind) {
    case WAIT_KIND.review: return '验收员的结论'
    case WAIT_KIND.dispatch: return '执行官交回的结果'
    case WAIT_KIND.decision:
      return wait.owner === null || wait.owner === undefined || wait.owner === 'you'
        ? '你的决定'
        : `${memberDisplayName(room, wait.owner)}的决定`
    case WAIT_KIND.question:
      return wait.owner === null || wait.owner === undefined || wait.owner === 'you'
        ? '你的回答'
        : `${memberDisplayName(room, wait.owner)}的回答`
    case WAIT_KIND.approval: return '你的确认'
    default: return '下一步'
  }
}

const cardWaitOf = room => {
  const pending = room?.pendingDecision
  if (pending?.status === 'open') {
    const owner = typeof pending.memberId === 'string' && pending.memberId !== '' ? pending.memberId : 'you'
    return {
      kind: WAIT_KIND.decision,
      owner,
      expectedEvent: WAIT_EXPECTED.decision,
      since: pending.at ?? null,
      deadline: pending.deadline ?? null,
      label: labelOf(room, { kind: WAIT_KIND.decision, owner }),
    }
  }
  const question = room?.openQuestion
  if (question !== null && question !== undefined && question !== '') {
    const owner = typeof question === 'object' && typeof question.memberId === 'string' && question.memberId !== ''
      ? question.memberId
      : 'you'
    return {
      kind: WAIT_KIND.question,
      owner,
      expectedEvent: WAIT_EXPECTED.question,
      since: typeof question === 'object' ? question.at ?? null : null,
      deadline: null,
      label: labelOf(room, { kind: WAIT_KIND.question, owner }),
    }
  }
  if (room?.contractApproval === 'pending') {
    return {
      kind: WAIT_KIND.approval,
      owner: 'you',
      expectedEvent: WAIT_EXPECTED.approval,
      since: null,
      deadline: null,
      label: labelOf(room, { kind: WAIT_KIND.approval, owner: 'you' }),
    }
  }
  return null
}

// 只给一个答案：先人卡，再平台等待（取最早到期的）。
export const currentWaitOf = (room, now = Date.now()) => {
  // 停下、暂停、已完成的房间不再“等”：人卡该怎么显示由 needsYou 管，别让旧房间背着一个等待。
  if (room?.state !== ROOM_STATE.active) return null
  const card = cardWaitOf(room)
  if (card !== null) return { ...card, overdue: false }
  const waits = activeWaitsOf(room, now)
    .slice()
    .sort((a, b) => (Number.isFinite(a.deadline) ? a.deadline : Infinity) - (Number.isFinite(b.deadline) ? b.deadline : Infinity))
  const first = waits[0]
  return first === undefined ? null : { ...first, label: labelOf(room, first) }
}

export const openWait = ({
  store,
  roomId,
  kind,
  owner = null,
  stage = null,
  expectedEvent = null,
  ttlMs = WAIT_TTL_MS[kind] ?? null,
  now = Date.now(),
} = {}) => {
  if (typeof roomId !== 'string' || roomId === '' || typeof kind !== 'string' || kind === '') return null
  const wait = {
    key: waitKeyOf({ kind, stage, owner }),
    kind,
    owner,
    stage,
    expectedEvent: expectedEvent ?? WAIT_EXPECTED[kind] ?? '',
    since: now,
    deadline: Number.isFinite(ttlMs) ? now + ttlMs : null,
  }
  applyRoundEvents({ store, roomId, events: [{ type: 'wait.opened', payload: wait }] })
  return wait
}

export const closeWait = ({ store, roomId, kind, stage = null, owner = null, reason = 'event' } = {}) => {
  if (typeof roomId !== 'string' || roomId === '') return false
  const key = waitKeyOf({ kind, stage, owner })
  const room = store.readRoom?.(roomId)
  if (room === null || room === undefined) return false
  if (!waitsOf(room).some(item => item?.key === key)) return false
  applyRoundEvents({ store, roomId, events: [{ type: 'wait.closed', payload: { key, reason } }] })
  return true
}

export const closeWaitsOfKind = ({ store, roomId, kind, stage = null, reason = 'event' } = {}) => {
  if (typeof roomId !== 'string' || roomId === '') return 0
  const room = store.readRoom?.(roomId)
  const matched = waitsOf(room).filter(item => item?.kind === kind && (stage === null || item?.stage === stage))
  if (matched.length === 0) return 0
  applyRoundEvents({ store, roomId, events: [{ type: 'wait.closed', payload: { kind, stage, reason, count: matched.length } }] })
  return matched.length
}

// 到期的等待只产出一条事实和一句人话，不自动停、不自动重试；同一条等待只报一次。
export const sweepOverdueWaits = ({ store, roomId, room = null, now = Date.now(), minutes = null } = {}) => {
  const current = room ?? store.readRoom?.(roomId) ?? null
  if (current === null || current.state !== ROOM_STATE.active) return []
  const overdue = activeWaitsOf(current, now).filter(wait => wait.overdue === true)
  if (overdue.length === 0) return []
  // 到期事件走命令层：reducer 只把这一条等待标成过期，房间状态和事件同事务。
  applyRoundEvents({
    store,
    roomId,
    events: overdue.map(wait => ({
      type: 'wait.overdue',
      payload: { key: wait.key, kind: wait.kind, stage: wait.stage, owner: wait.owner, at: now },
    })),
  })
  const noticed = []
  for (const wait of overdue) {
    const label = labelOf(current, wait)
    const waited = Number.isFinite(wait.since) ? Math.max(1, Math.round((now - wait.since) / 60_000)) : null
    const text = minutes === null
      ? `还在等${label}；已经超过 ${waited ?? '一'} 分钟。`
      : `还在等${label}；已经超过 ${minutes} 分钟。`
    store.appendMessage?.(roomId, {
      kind: 'system',
      text,
      meta: { kind: 'wait_overdue', waitKey: wait.key, waitKind: wait.kind },
    })
    noticed.push(wait)
  }
  return noticed
}
