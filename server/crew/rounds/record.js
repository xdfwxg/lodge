import { randomUUID } from 'node:crypto'
import { ROUND_FIELDS } from '../../../shared/work-round.js'
import { ROOM_STATE, ROUND_STATUS, STAGE_STATE } from '../../../shared/states.js'
import { DEFAULT_ROUND_BUDGET_MICRO_USD, DEFAULT_ROUND_TOKEN_BUDGET } from '../../../shared/usage.js'
import { withStepIdentity } from './step-identity.js'

export const newRoundId = () => `round-${randomUUID().slice(0, 8)}`
export const newGoalId = () => `goal-${randomUUID().slice(0, 8)}`

// 上一轮交付的四组事实：文件、重做、回合/费用、用时。交付卡只拿这份摘要，
// 不把上一轮的完整轮次塞进房间视图。
export const previousDeliveryOf = round => {
  if (round === null || round === undefined) return null
  const trace = round.deliverySnapshot ?? null
  const stages = Array.isArray(trace?.stages) ? trace.stages : (Array.isArray(round.stages) ? round.stages : [])
  const files = new Set()
  let reworks = 0
  for (const stage of stages) {
    for (const file of Array.isArray(stage?.changedFiles) ? stage.changedFiles : []) files.add(file)
    reworks += Number(stage?.ncrCount) || 0
  }
  const passed = trace === null
    ? stages.length > 0 && stages.every(stage => stage?.state === STAGE_STATE.passed)
    : stages.every(stage => stage?.passed === true)
  const startedAt = Number(round.startedAt)
  const completedAt = Number(round.completedAt)
  return {
    completedAt: Number.isFinite(completedAt) && completedAt > 0 ? completedAt : null,
    status: typeof round.status === 'string' ? round.status : null,
    files: files.size,
    reworks,
    turns: Number(round.usage?.turns) || 0,
    costMicroUsd: Number(round.usage?.costMicroUsd) || 0,
    costStatus: typeof round.usage?.costStatus === 'string' ? round.usage.costStatus : null,
    durationMs: Number.isFinite(startedAt) && Number.isFinite(completedAt) && completedAt > startedAt
      ? completedAt - startedAt
      : null,
    passed: stages.length === 0 ? null : passed,
  }
}

// 列表只带回答问题需要的字段；完整轮次只在当前视图或只读详情里给。
export const roundSummaryOf = round => ({
  id: round.id,
  goalId: round.goalId ?? null,
  roomId: round.roomId,
  projectId: round.projectId ?? null,
  ordinal: round.ordinal,
  status: round.status,
  name: round.name,
  goal: round.goal,
  startedAt: round.startedAt ?? null,
  completedAt: round.completedAt ?? null,
  completedCommit: round.completedCommit ?? null,
  usage: round.usage ?? null,
})

const TITLE_PAIRS = [['「', '」'], ['《', '》'], ['（', '）'], ['【', '】'], ['(', ')'], ['[', ']']]

const cutTitle = text => {
  let cut = text.slice(0, 24)
  for (const [open, close] of TITLE_PAIRS) {
    const opens = cut.split(open).length - 1
    const closes = cut.split(close).length - 1
    if (opens > closes) cut = cut.slice(0, cut.lastIndexOf(open))
  }
  cut = cut.replace(/[\s，,；;：:、]+$/, '')
  return cut === '' ? text.slice(0, 24) : cut
}

// 目标进列表、历史或房间名时的统一短标题；截断规则只在这里。
export const shortTitleOf = (goal, { ellipsis = true } = {}) => {
  const text = typeof goal === 'string' ? goal.trim() : ''
  if (text === '') return ''
  return text.length > 24 ? `${cutTitle(text)}${ellipsis ? '…' : ''}` : text
}

const titleOf = goal => shortTitleOf(goal) || null

const roundFieldsOf = room => Object.fromEntries(
  ROUND_FIELDS
    .filter(field => room[field] !== undefined)
    .map(field => [field, room[field]]),
)

export const buildRoundFromRoom = ({
  room,
  id = newRoundId(),
  projectId = null,
  ordinal = 1,
  status = ROUND_STATUS.active,
  inputs = null,
  goalId = newGoalId(),
}) => ({
  id,
  goalId,
  roomId: room.id,
  projectId,
  ordinal,
  status,
  name: titleOf(room.goal) ?? room.name,
  ...roundFieldsOf(room),
  ...(inputs === null ? {} : { inputs }),
  // 新轮沿用房间的显式预算；没有就用默认保险丝，不把“没设”当成“不封顶”。
  budgetMicroUsd: Number.isFinite(Number(room.budgetMicroUsd)) && Number(room.budgetMicroUsd) > 0
    ? Number(room.budgetMicroUsd)
    : DEFAULT_ROUND_BUDGET_MICRO_USD,
  budgetTokens: Number.isFinite(Number(room.budgetTokens)) && Number(room.budgetTokens) > 0
    ? Number(room.budgetTokens)
    : DEFAULT_ROUND_TOKEN_BUDGET,
  mergeResolved: null,
  previews: [],
  reviewRetriedAt: null,
  reviewRetried: null,
  // 这些是“某一轮”的事实，新一轮从不继承上一轮。
  sessionEpoch: 0,
  scopeGrants: {},
  boundaryRetries: {},
  selfCheckRetries: {},
  supplement: null,
  stageDiagnostics: {},
  pendingDecision: null,
  origin: {
    sourceRoomId: room.sourceRoomId ?? null,
    sourceName: room.sourceName ?? null,
  },
  previousRoundId: room.lastRoundId ?? null,
  startedAt: Date.now(),
})

export const buildRound = ({
  room,
  goal,
  name,
  projectId = null,
  ordinal = 1,
  status = ROUND_STATUS.active,
  plan = null,
  boundary = null,
  stages,
  gate = null,
  autoDeliver = false,
  orchestration = null,
  constraints = [],
  decisions = [],
  budgetMicroUsd = null,
  budgetTokens = null,
  origin = null,
  inputs = null,
  goalId = null,
}) => {
  const resolvedGoalId = goalId ?? newGoalId()
  const id = newRoundId()
  const resolvedStages = withStepIdentity({
    goalId: resolvedGoalId,
    roundId: id,
    stages,
    contractRevision: plan?.contract?.revision ?? 1,
  })
  return {
    id,
    goalId: resolvedGoalId,
    roomId: room.id,
    projectId,
    ordinal,
    status,
    name: name || goal,
    goal,
    ...(inputs === null ? {} : { inputs }),
    plan,
    boundary,
    stages: resolvedStages,
    gate,
    ...(autoDeliver ? { autoDeliver: true } : {}),
    orchestration,
    constraints,
    decisions,
    usage: undefined,
    budgetMicroUsd: Number.isFinite(budgetMicroUsd) && budgetMicroUsd > 0 ? budgetMicroUsd : DEFAULT_ROUND_BUDGET_MICRO_USD,
    budgetTokens: Number.isFinite(budgetTokens) && budgetTokens > 0 ? budgetTokens : DEFAULT_ROUND_TOKEN_BUDGET,
    openQuestion: null,
    planBlock: null,
    // 上一次停在等人的原因：同一句再来时不装第一次，卡片会提示可能需要改目标。
    lastPlanBlock: null,
    // 某一轮的会话边界、授权和重试计数：新的一轮从头开始。
    sessionEpoch: 0,
    scopeGrants: {},
    boundaryRetries: {},
    selfCheckRetries: {},
    reviewRetried: null,
    supplement: null,
    lastPlannerDecision: null,
    pendingDecision: null,
    blocked: null,
    mergeConflict: null,
    mergeResolved: null,
    previews: [],
    reviewRetriedAt: null,
    stageDiagnostics: {},
    stageBases: {},
    stageBaseManifests: {},
    startHead: room.workspaceHead ?? room.startHead ?? null,
    workspaceHead: null,
    completedAt: null,
    completedCommit: null,
    completion: null,
    origin: origin ?? { sourceRoomId: room.sourceRoomId ?? null, sourceName: room.sourceName ?? null },
    previousRoundId: room.lastRoundId ?? null,
    startedAt: Date.now(),
  }
}

export const studioFromRoom = (room, round) => {
  const studio = {
    ...room,
    state: ROOM_STATE.active,
    activeRoundId: round.id,
    lastRoundId: room.lastRoundId ?? null,
    defaultProjectId: round.projectId ?? room.defaultProjectId ?? null,
    idle: false,
  }
  for (const field of ROUND_FIELDS) delete studio[field]
  delete studio.workRound
  delete studio.workRoundId
  return studio
}

export const composeRoundView = (studio, round) => {
  const view = { ...studio }
  for (const field of ROUND_FIELDS) {
    if (round[field] !== undefined) view[field] = round[field]
  }
  view.workRound = round
  view.workRoundId = round.id
  return view
}
