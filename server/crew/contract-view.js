// 房间里的合同视图：只读 task.package 和 check.receipt，不从当前房间重拼任务内容。
// 阶段状态和最新判定可以来自事件；目标、要求、例子、边界必须来自 manifest。
import { STAGE_STATE } from '../../shared/states.js'

const shortHashOf = hash => (
  typeof hash === 'string' ? hash.replace(/^sha256:/, '').slice(0, 8) : ''
)

const manifestsOf = ({ events, roundId }) => events.filter(event => (
  event?.type === 'task.package' &&
  event.payload?.content !== null &&
  typeof event.payload?.content === 'object' &&
  (roundId === '' || event.payload.content.roundId === undefined ||
    event.payload.content.roundId === '' || event.payload.content.roundId === roundId)
))

// 同一阶段可能因为合同修订留下多份 manifest；合同页只认这一阶段最后派发的那份。
const latestByStageOf = ({ events, roundId }) => {
  const latest = new Map()
  for (const manifest of manifestsOf({ events, roundId })) {
    latest.set(manifest.payload.content.stageIndex, manifest)
  }
  return latest
}

const checkOf = receipt => (
  receipt === null
    ? null
    : {
      receiptId: receipt.id,
      status: receipt.status,
      command: receipt.command,
      exit: receipt.exit,
      vacuous: receipt.vacuous === true,
      mutation: receipt.mutationStatus ?? 'unknown',
    }
)

const requirementsOf = ({ content, receipts }) => {
  const latest = new Map()
  for (const receipt of receipts) {
    for (const id of Array.isArray(receipt.clauseIds) ? receipt.clauseIds : []) {
      latest.set(id, receipt)
    }
  }
  return (Array.isArray(content.acceptance) ? content.acceptance : []).map(item => ({
    id: item.id ?? '',
    statement: item.statement ?? '',
    observable: item.observable ?? '',
    examples: Array.isArray(item?.acceptance?.examples) ? item.acceptance.examples : [],
    acceptanceKind: item?.acceptance?.kind ?? null,
    acceptanceWhy: item?.acceptance?.why ?? '',
    check: checkOf(latest.get(item.id) ?? null),
  }))
}

const factsOf = ({ list, roundId }) => {
  const receipts = new Map()
  const verdicts = new Map()
  const passed = new Map()
  const inRound = event => (
    roundId === '' || event?.roundId === undefined || event?.roundId === null || event.roundId === roundId
  )
  for (const event of list) {
    if (!inRound(event)) continue
    if (event?.type === 'check.receipt') {
      const hash = event.payload?.taskContentHash
      if (typeof hash !== 'string' || hash === '') continue
      if (!receipts.has(hash)) receipts.set(hash, [])
      receipts.get(hash).push(event.payload)
      continue
    }
    if (event?.type === 'verdict.recorded') {
      verdicts.set(event.payload?.stage, event)
      continue
    }
    if (event?.type === 'review.passed' && event.payload?.passed === true) {
      passed.set(event.payload?.stage, event)
    }
  }
  return { receipts, verdicts, passed }
}

const viewOfManifest = ({ manifest, facts, stages }) => {
  const content = manifest.payload.content
  const receipts = facts.receipts.get(manifest.payload.taskContentHash) ?? []
  const verdict = facts.verdicts.get(content.stageIndex)
  const passed = facts.passed.get(content.stageIndex)
  const stageState = stages[content.stageIndex]?.state ?? null
  // 一位验收员通过不等于这一步通过；只有 quorum 通过或阶段状态已经 passed 才算。
  const outcome = passed !== undefined || stageState === STAGE_STATE.passed
    ? { pass: true, at: passed?.at ?? null, reason: '' }
    : verdict !== undefined && verdict.payload.pass !== true
      ? {
        pass: false,
        at: verdict.at ?? null,
        reason: verdict.payload.reason ?? verdict.payload.judgment?.reason ?? '',
      }
      : null
  return {
    stageIndex: content.stageIndex,
    stage: content.stage === null || content.stage === undefined
      ? null
      : {
        index: content.stage.index ?? content.stageIndex,
        title: content.stage.title ?? '',
        deliverable: content.stage.deliverable ?? '',
        kind: content.stage.kind ?? '',
      },
    goal: content.goal ?? '',
    packageSchemaVersion: manifest.payload.packageSchemaVersion ?? content.schemaVersion ?? null,
    taskContentHash: manifest.payload.taskContentHash ?? null,
    shortHash: shortHashOf(manifest.payload.taskContentHash),
    createdAt: manifest.payload.createdAt ?? manifest.at ?? null,
    requirements: requirementsOf({ content, receipts }),
    contract: content.contract === null || content.contract === undefined
      ? null
      : {
        revision: content.contract.revision ?? null,
        boundaries: Array.isArray(content.contract.boundaries) ? content.contract.boundaries : [],
        nonGoals: Array.isArray(content.contract.nonGoals) ? content.contract.nonGoals : [],
        assumptions: Array.isArray(content.contract.assumptions) ? content.contract.assumptions : [],
      },
    stageState,
    outcome,
  }
}

export const contractViewOf = ({ room, events = [], stageIndex = null } = {}) => {
  if (room?.roomType !== 'studio') return null
  const list = Array.isArray(events) ? events : []
  const stages = Array.isArray(room?.stages) ? room.stages : []
  const roundId = room?.workRound?.id ?? room?.activeRoundId ?? ''
  const latest = latestByStageOf({ events: list, roundId })
  if (latest.size === 0) return null
  const active = stages.findIndex(stage => stage?.state === STAGE_STATE.active)
  // 进行中的这一步必须有自己的 manifest；没有就不显示入口，不拿上一步的合同冒充。
  const wanted = Number.isInteger(stageIndex) ? stageIndex : (active >= 0 ? active : null)
  if (wanted !== null && !latest.has(wanted)) return null
  const selected = wanted ?? Math.max(...latest.keys())
  const facts = factsOf({ list, roundId })
  const contracts = [...latest.values()]
    .map(manifest => viewOfManifest({ manifest, facts, stages }))
    .sort((a, b) => a.stageIndex - b.stageIndex)
  return {
    ...(contracts.find(contract => contract.stageIndex === selected) ?? contracts.at(-1)),
    contracts,
  }
}
