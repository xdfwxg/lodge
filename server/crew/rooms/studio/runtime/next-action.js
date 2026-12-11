// 一个活动回合的“下一步”不变量：有人在跑、有等待、有人要拍板、或有排队命令。
// 四个来源只在这里派生一次，运行时对账、空转报告和界面读同一份；四者都没有就是平台空转。
import { APPROVAL_STATE, ROOM_STATE, ROUND_STATUS, STAGE_STATE } from '../../../../../shared/states.js'
import { activeWaitsOf } from '../../../waits.js'

export const NEXT_ACTION_MS = 60_000

const runningOf = room => {
  const actions = []
  const busy = Array.isArray(room?.busyMembers) ? room.busyMembers : []
  if (busy.length > 0) actions.push({ kind: 'running', members: busy.length })
  const turns = (Array.isArray(room?.turnQueue) ? room.turnQueue : [])
    .filter(item => item?.state === 'running' || item?.state === 'queued')
  if (turns.length > 0) actions.push({ kind: 'running', turns: turns.length })
  return actions
}

const waitingOf = (room, now) => activeWaitsOf(room, now)
  .map(wait => ({
    kind: 'wait',
    wait: wait.kind,
    owner: wait.owner ?? null,
    stage: wait.stage ?? null,
    deadline: Number.isFinite(wait.deadline) ? wait.deadline : null,
  }))

// 要人拍的卡：合同批准、开放问题、停因、决策卡、签收卡、引擎审批。
const cardsOf = room => {
  const round = room?.workRound ?? {}
  const cards = []
  if (round.contractApproval === 'pending') cards.push({ kind: 'card', card: 'contract', stage: 0 })
  if (typeof room?.openQuestion === 'string' && room.openQuestion.trim() !== '') {
    cards.push({ kind: 'card', card: 'question' })
  }
  if (room?.blocked !== null && room?.blocked !== undefined) {
    cards.push({ kind: 'card', card: 'blocked', stage: room.blocked.stage ?? null })
  }
  if (room?.pendingDecision?.status === 'open') {
    cards.push({ kind: 'card', card: 'decision', stage: room.pendingDecision.stage ?? null })
  }
  if (room?.pendingSignoff !== null && room?.pendingSignoff !== undefined) {
    cards.push({ kind: 'card', card: 'signoff', stage: room.pendingSignoff.stage ?? null })
  }
  const approvals = (Array.isArray(room?.approvals) ? room.approvals : [])
    .filter(item => item?.state === APPROVAL_STATE.pending)
  if (approvals.length > 0) cards.push({ kind: 'card', card: 'approval', count: approvals.length })
  return cards
}

const queuedOf = queue => (Array.isArray(queue) ? queue : [])
  .filter(item => item?.status === 'pending' || item?.status === 'leased')
  .map(item => ({ kind: 'queue', work: item.kind ?? null }))

// 派生：这一拍有哪些“下一步”，以及房间是不是活着。没有动作不是错误，是待对账。
export const nextActionsOf = ({ room = null, queue = [], now = Date.now() } = {}) => {
  const round = room?.workRound ?? null
  const active = round !== null &&
    round.status === ROUND_STATUS.active &&
    room.state === ROOM_STATE.active
  if (!active) return { active: false, actions: [] }
  return {
    active: true,
    actions: [
      ...runningOf(room),
      ...waitingOf(room, now),
      ...cardsOf(room),
      ...queuedOf(queue),
    ],
  }
}

/**
 * 没有下一步时返回缺口的形状，交给对账循环补；有下一步就返回 null。
 * 只有一种“没有”算平台空转：轮次还活着、有人手、且过了一拍还没有任何动作。
 */
// 一个回合只有一个“下一步”：在跑的回合和它自己的等待描述的是同一棒，合并成 turn；
// 人卡和队列是另外两类。两类以上同时存在就是平台 bug，记事实但不猜哪一个对。
export const nextActionOf = ({ room = null, queue = [], now = Date.now() } = {}) => {
  const { active, actions } = nextActionsOf({ room, queue, now })
  if (!active) return { active: false, action: null, conflict: false }
  const turn = actions.find(item => item.kind === 'running') ?? actions.find(item => item.kind === 'wait') ?? null
  const card = actions.find(item => item.kind === 'card') ?? null
  const queued = actions.find(item => item.kind === 'queue') ?? null
  const chosen = [turn, card, queued].filter(Boolean)
  return {
    active: true,
    action: turn ?? card ?? queued ?? null,
    actions,
    conflict: chosen.length > 1,
  }
}

export const nextActionMissingOf = ({ room, queue = [], now = Date.now(), thresholdMs = NEXT_ACTION_MS } = {}) => {
  const { active, actions } = nextActionsOf({ room, queue, now })
  if (!active) return null
  if (actions.length > 0) return null
  const round = room.workRound
  const stages = Array.isArray(round.stages) ? round.stages : []
  const stageIndex = stages.findIndex(stage => stage?.state === STAGE_STATE.active && stage?.spine !== true)
  // 全部步骤都过了、轮次还活着：这是“该收口”，对账循环能补。
  // 对齐/等待之类的非交付步骤没有可补的动作，交给它自己的等待事实表达。
  const completionPending = stageIndex < 0 && stages.length > 0 &&
    stages.every(stage => stage?.state === STAGE_STATE.passed)
  if (stageIndex < 0 && !completionPending) return null
  const updatedAt = Number(round.updatedAt ?? 0)
  if (updatedAt <= 0 || now - updatedAt < thresholdMs) return null
  return {
    roundId: round.id ?? null,
    stageIndex: stageIndex >= 0 ? stageIndex : null,
    completionPending,
    idleFor: now - updatedAt,
  }
}
