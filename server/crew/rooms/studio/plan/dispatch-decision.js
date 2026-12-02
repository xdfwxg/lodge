import { planDispatch } from '../../../orchestration/index.js'
import { clauseIdsOf, packageOfWorker } from '../delivery/write-boundary.js'
import { PROOF_FILE, packageProofFile } from '../../../../../shared/proof.js'

// 这一步派给谁、并行还是单跑、每人拿哪一块工作包、证明写在哪。
// 合并能力不足时退回一个人；store、发消息和摆工作副本由 runtime/stage 执行。
export const decideStageDispatch = ({
  room,
  stage,
  index,
  workers = [],
  only = null,
  cancelledMemberIds = [],
  workspaceCaps = {},
  readOnly = false,
} = {}) => {
  if (workers.length === 0) return { action: 'no-workers' }

  const plan = planDispatch({ room, stage, index, workers })
  let assignees = plan.assignees
  if (Array.isArray(only) && only.length > 0) {
    // 重试一个分支时，同一阶段被取消的兄弟分支一起复活；否则这一步永远凑不齐。
    const cancelled = new Set(cancelledMemberIds)
    assignees = assignees.filter(id => only.includes(id) || cancelled.has(id))
  }
  if (assignees.length === 0) return { action: 'no-assignees' }

  let mergeFallback = null
  if (assignees.length > 1 && workspaceCaps.merge !== true) {
    mergeFallback = { requested: assignees.length, kept: assignees[0] }
    assignees = assignees.slice(0, 1)
  }

  const parallel = assignees.length > 1
  const packages = Array.isArray(stage.packages) ? stage.packages : []
  const targets = assignees.map((memberId, at) => ({
    memberId,
    workPackage: packageOfWorker({ packages, assignees, memberId }),
    clauseIds: clauseIdsOf({ packages, assignees, memberId }),
    // 并行阶段一个包一份证明，根目录的 lodge-proof.json 只给单包阶段。
    proofFile: parallel ? packageProofFile(Math.max(0, at)) : PROOF_FILE,
  }))

  return {
    action: 'start',
    strategy: plan.strategy.id,
    note: plan.note,
    assignees,
    parallel,
    readOnly,
    mergeFallback,
    targets,
  }
}
