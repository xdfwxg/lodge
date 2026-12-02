import { STAGE_STATE } from '../../../../../shared/states.js'
import { CONFLICT_REPAIR_LIMIT } from '../delivery/conflict-repair.js'

// 这一步现在能不能合并：阶段在跑、没有挂着的冲突、有集成目录且工作区能合并。
export const decideIntegrateStart = ({
  workStage = false,
  stageState = '',
  stageIndex,
  mergeConflictStage = null,
  repoPath = '',
  mergeCapable = false,
} = {}) => {
  if (!workStage) return { action: 'silent', reason: 'not-work-stage' }
  if (stageState !== STAGE_STATE.active) return { action: 'silent', reason: 'not-active' }
  if (mergeConflictStage === stageIndex) return { action: 'silent', reason: 'conflict' }
  if (typeof repoPath !== 'string' || repoPath === '') return { action: 'skip', reason: 'no-repo' }
  if (mergeCapable !== true) return { action: 'skip', reason: 'no-merge' }
  return { action: 'start' }
}

// 合并冲突先交给负责这一包的执行官修；次数用完才把选择交回人。
export const decideConflictOutcome = ({ attempts = 0, repairAvailable = false } = {}) => {
  const attempt = attempts + 1
  return repairAvailable && attempts < CONFLICT_REPAIR_LIMIT
    ? { action: 'repair', attempt }
    : { action: 'human', attempt }
}

// 合并后的提交怎么收口：没有提交就说清；已经送过审就只清阻塞；否则写结果证据。
export const decideAcceptHead = ({
  head = '',
  alreadyReviewed = false,
  alreadyAtHead = false,
  hasVerifier = false,
} = {}) => {
  if (typeof head !== 'string' || head === '') return { action: 'missing' }
  if (alreadyReviewed || alreadyAtHead) return { action: 'skip' }
  return { action: 'evidence', review: hasVerifier }
}

// 一位成员收口后，整步的交接都齐了才需要合并。
export const decideSettleWorker = ({ assignment = null, dispatch = null } = {}) => {
  if (assignment === null || assignment === undefined || dispatch === null || dispatch === undefined) return null
  if (dispatch.pending.length > 0) return null
  return {
    stageIndex: assignment.stageIndex,
    workers: [...dispatch.workers],
    base: dispatch.base,
    failed: [...dispatch.failed],
  }
}
