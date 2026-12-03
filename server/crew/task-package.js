// base 版任务包：把房间/阶段/契约投影成一次交接的结构化事实。
// 它不是第二份真相：不落库、不能编辑，prompt 只是它的渲染；输入路径仍由 surface 解析。
import { taskEnvironmentOf } from './task-environment.js'
import { historyForTurnOf } from './history-contract.js'
import { PROOF_FILE, proofSpecOf } from '../../shared/proof.js'
import { STAGE_STATUS } from '../../shared/states.js'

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

export const taskPackageOf = ({
  room,
  memberId = '',
  messages = [],
  inputs = null,
  environment = null,
  stage = null,
  workPackage = null,
  stageIndex = null,
  proofFile = PROOF_FILE,
  assignmentId = '',
  turnId = '',
} = {}) => {
  const stages = Array.isArray(room?.stages) ? room.stages : []
  const index = Number.isInteger(stageIndex)
    ? stageIndex
    : stages.findIndex(item => item?.state === STAGE_STATUS.active)
  const current = stage ?? (index >= 0 ? stages[index] ?? null : null)
  const contract = room?.plan?.contract ?? null
  const clauseIds = Array.isArray(current?.clauseIds) ? current.clauseIds : []
  const acceptance = contract === null
    ? []
    : listOf(contract.outcomes).filter(outcome => (
      clauseIds.length === 0 || clauseIds.includes(outcome?.id)
    )).map(outcome => ({
      id: outcome?.id ?? '',
      statement: outcome?.statement ?? '',
      observable: outcome?.observable ?? '',
      acceptance: outcome?.acceptance ?? null,
    }))
  const env = environment ?? taskEnvironmentOf({ room, memberId, inputs })
  return {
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
      },
    workPackage: normalizeWorkPackage(workPackage),
    acceptance,
    contract: contract === null
      ? null
      : {
        boundaries: listOf(contract.boundaries),
        nonGoals: listOf(contract.nonGoals),
        assumptions: listOf(contract.assumptions),
      },
    inputs: Array.isArray(env?.inputs) ? env.inputs : [],
    environment: {
      workspace: env?.workspace ?? memberId,
      tools: Array.isArray(env?.tools) ? env.tools : [],
    },
    history: historyForTurnOf({ room, memberId, messages }),
    evidence: {
      proof: proofSpecOf(proofFile ?? PROOF_FILE),
    },
  }
}
