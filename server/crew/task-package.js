// base 版任务包：把房间/阶段/契约投影成一次交接的结构化事实。
// 它不是第二份真相：不落库、不能编辑，prompt 只是它的渲染；输入路径仍由 surface 解析。
import { createHash } from 'node:crypto'
import { taskEnvironmentOf } from './task-environment.js'
import { historyForTurnOf } from './history-contract.js'
import { proofSpecOf } from '../../shared/proof.js'
import { STAGE_STATUS } from '../../shared/states.js'
import { stepHeadingAt, stepNumberAt } from '../../shared/step-label.js'
import { canonicalJsonOf } from './contract-revision.js'
import { coverageRequirementsOf, hasLaterWorkStage } from './rooms/studio/facade.js'
import { memberOf } from './room-members.js'
import { capabilityEnvelopeOf, stableCapabilitiesOf } from './capability-envelope.js'

// 任务内容有独立的 schema 版本：以后加字段不会悄悄改变旧 hash 的含义。
// v2：environment.capabilities 从布尔事实变成能力信封（workspace / render / vision）。
export const TASK_PACKAGE_SCHEMA_VERSION = 2

const listOf = (value, limit = 6) => (
  Array.isArray(value) ? value.filter(item => item !== null && item !== undefined).slice(0, limit) : []
)

const normalizePackage = item => ({
  title: item?.title ?? '',
  files: listOf(item?.files, 12),
  clauseIds: listOf(item?.clauseIds, 6),
})

const normalizeWorkPackage = value => {
  if (value === null || value === undefined) return null
  return Array.isArray(value) ? value.map(normalizePackage) : normalizePackage(value)
}

// 契约的限制项只在真有内容时出现；prompt 和 gate-context 用同一个判断，避免一边说有、一边没写。
export const contractLimitsOf = contract => {
  if (contract === null || typeof contract !== 'object') return null
  const boundaries = Array.isArray(contract.boundaries) ? contract.boundaries : []
  const nonGoals = Array.isArray(contract.nonGoals) ? contract.nonGoals : []
  const assumptions = Array.isArray(contract.assumptions) ? contract.assumptions : []
  if (boundaries.length === 0 && nonGoals.length === 0 && assumptions.length === 0) return null
  return {
    ...(boundaries.length === 0 ? {} : { boundaries }),
    ...(nonGoals.length === 0 ? {} : { nonGoals }),
    ...(assumptions.length === 0 ? {} : { assumptions }),
  }
}

const lastChecksOf = (messages, index) => {
  const verdict = [...(Array.isArray(messages) ? messages : [])].reverse().find(message => (
    message?.kind === 'verdict' &&
    (message.meta?.stage ?? -1) === index &&
    Array.isArray(message.meta?.acceptanceChecks)
  ))
  return Array.isArray(verdict?.meta?.acceptanceChecks) ? verdict.meta.acceptanceChecks : []
}

const stageViewOf = (stages, item, index) => ({
  index,
  number: stepNumberAt(stages, index),
  heading: stepHeadingAt(stages, index, { title: item?.title ?? '', maxTitle: 120 }) ?? '',
  title: item?.title ?? '',
  kind: item?.kind ?? '',
  state: item?.state ?? '',
  deliverable: item?.deliverable ?? '',
  clauseIds: Array.isArray(item?.clauseIds) ? item.clauseIds : [],
})

export const taskPackageOf = ({
  room,
  memberId = '',
  messages = [],
  inputs = null,
  environment = null,
  stage = null,
  workPackage = null,
  stageIndex = null,
  assignmentId = '',
  turnId = '',
  engines = [],
  checks = [],
  historyNotes = '',
  // 返工只带还开着的要求：不在其中的条款已经验过或归人，执行官不用重做。
  focusClauseIds = null,
} = {}) => {
  const stages = Array.isArray(room?.stages) ? room.stages : []
  const index = Number.isInteger(stageIndex)
    ? stageIndex
    : stages.findIndex(item => item?.state === STAGE_STATUS.active)
  const current = stage ?? (index >= 0 ? stages[index] ?? null : null)
  const contract = room?.plan?.contract ?? null
  const clauseIds = Array.isArray(current?.clauseIds) ? current.clauseIds : []
  const focus = Array.isArray(focusClauseIds)
    ? new Set(focusClauseIds.filter(id => typeof id === 'string' && id !== ''))
    : null
  const stageViews = stages.map((item, at) => stageViewOf(stages, item, at))
  const lastChecks = lastChecksOf(messages, index)
  const outcomes = contract === null ? [] : listOf(contract.outcomes)
  const scoped = outcomes.filter(outcome => clauseIds.length === 0 || clauseIds.includes(outcome?.id))
  // 过期或写错的 focus 不能让返工范围变成空的：一条都对不上就按整步。
  // 验收清单本身保持全量：任务身份和收据按同一条 hash 对账，返工范围只影响渲染。
  const focused = focus === null ? null : scoped.filter(outcome => focus.has(outcome?.id))
  const effectiveFocus = focused !== null && focused.length > 0 ? focused : null
  const acceptance = scoped.map(outcome => {
      const measured = lastChecks.filter(check => check?.id === outcome?.id)
      return {
        id: outcome?.id ?? '',
        statement: outcome?.statement ?? '',
        observable: outcome?.observable ?? '',
        ...(Array.isArray(outcome?.covers) && outcome.covers.length > 0 ? { covers: outcome.covers } : {}),
        ...(Array.isArray(outcome?.dependsOn) && outcome.dependsOn.length > 0 ? { dependsOn: outcome.dependsOn } : {}),
        acceptance: outcome?.acceptance ?? null,
        ...(measured.length === 0 ? {} : { lastChecks: measured }),
      }
    })
  // 契约房用当前阶段的契约条目；老房没有契约，仍要给出这一步的交付物和 done 文本。
  const requirements = contract === null
    ? (current === null ? [] : coverageRequirementsOf({ room, stageIndex: index }))
    : acceptance
  const env = environment ?? taskEnvironmentOf({ room, memberId, inputs })
  const pkg = {
    identity: {
      roomId: room?.id ?? '',
      roundId: room?.workRound?.id ?? room?.activeRoundId ?? '',
      stageIndex: index,
      memberId,
      assignmentId,
      turnId,
    },
    goal: room?.goal ?? '',
    stage: current === null
      ? null
      : {
        title: current.title ?? '',
        deliverable: current.deliverable ?? '',
        kind: current.kind ?? '',
        behavior: current.behavior ?? '',
        clauseIds,
        dependsOn: Array.isArray(current.dependsOn) ? current.dependsOn : [],
      },
    stages: stageViews,
    remainingDeliverableCount: stages.filter((item, at) => at > index && item?.kind === 'deliverable').length,
    hasLaterWorkStage: hasLaterWorkStage({ stages }, index),
    workPackage: normalizeWorkPackage(workPackage),
    // 返工这一拍只讲这些要求；它只影响提示词和 gate-context，不进任务身份。
    focusClauseIds: effectiveFocus === null ? null : effectiveFocus.map(item => item.id),
    acceptance,
    requirements,
    done: listOf(room?.plan?.done, 6),
    constraints: listOf(room?.constraints, 6),
    contract: contract === null
      ? null
      : {
        ...(Number.isInteger(contract.revision) ? { revision: contract.revision } : {}),
        ...(typeof contract.hash === 'string' && contract.hash !== '' ? { hash: contract.hash } : {}),
        boundaries: listOf(contract.boundaries),
        nonGoals: listOf(contract.nonGoals),
        assumptions: listOf(contract.assumptions),
      },
    decision: room?.pendingDecision?.status === 'answered' ? room.pendingDecision : null,
    mergeResolved: room?.mergeResolved ?? null,
    planning: {
      handoffBrief: room?.handoffBrief ?? null,
      engines: listOf(engines, 20),
      checks: listOf(checks, 10),
      priorContracts: (Array.isArray(room?.sharedMemory) ? room.sharedMemory : [])
        .filter(entry => entry?.contract !== null && entry?.contract !== undefined)
        .slice(0, 2),
    },
    inputs: Array.isArray(env?.inputs) ? env.inputs : [],
    // 这一轮的起点：HEAD + 开工前已有的改动；证据和视图都引用它。
    baseline: room?.baseline ?? null,
    environment: {
      workspace: env?.workspace ?? memberId,
      tools: Array.isArray(env?.tools) ? env.tools : [],
      // 完整信封给这一回合的提示词和 gate-context；成员级能力不进下面的 taskContent。
      capabilities: capabilityEnvelopeOf({ room, member: memberOf(room, memberId), render: room?.render }),
    },
    history: {
      ...historyForTurnOf({ room, memberId, messages }),
      notes: historyNotes,
    },
    evidence: {
      proof: proofSpecOf(),
    },
  }
  // 角色无关的任务内容：成员、assignment、turn、阶段运行状态和展示字段不进来。
  const taskContent = {
    schemaVersion: TASK_PACKAGE_SCHEMA_VERSION,
    roomId: pkg.identity.roomId,
    roundId: pkg.identity.roundId,
    stageIndex: pkg.identity.stageIndex,
    goal: pkg.goal,
    stage: pkg.stage === null
      ? null
      : {
        index: pkg.identity.stageIndex,
        title: pkg.stage.title,
        deliverable: pkg.stage.deliverable,
        kind: pkg.stage.kind,
        behavior: pkg.stage.behavior,
        clauseIds: pkg.stage.clauseIds,
        dependsOn: pkg.stage.dependsOn,
      },
    acceptance: pkg.acceptance.map(item => ({
      id: item.id,
      statement: item.statement,
      observable: item.observable,
      ...(Array.isArray(item.covers) ? { covers: item.covers } : {}),
      acceptance: item.acceptance,
    })),
    contract: pkg.contract,
    inputs: pkg.inputs,
    baseline: pkg.baseline === null || pkg.baseline === undefined ? null : { head: pkg.baseline.head ?? '' },
    // 任务身份只含房间级、跨成员稳定的能力；vision/role/时间戳不能改变同一阶段的 hash。
    environment: { capabilities: stableCapabilitiesOf(pkg.environment.capabilities) },
  }
  return {
    ...pkg,
    packageSchemaVersion: TASK_PACKAGE_SCHEMA_VERSION,
    taskContent,
    taskContentHash: taskContentHashOf(taskContent),
  }
}

export const taskContentHashOf = content => `sha256:${createHash('sha256').update(canonicalJsonOf(content)).digest('hex')}`
