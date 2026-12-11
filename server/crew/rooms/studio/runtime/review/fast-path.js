// 小任务快路：验证深度由验证账决定——这一步每条义务都是 machine 且已经 verified、
// 检查全绿并绑住改动、没碰受保护文件、没改既有测试、改动都在计划写过的文件里，
// 就不起整轮验收员，平台落一条判定继续推进。它换掉的是“再看一遍”，不是“风险核对”。
// 任何一条不满足就照常复核；这里只做保守判断，不做语义推断。
import { existingTestChangesOf, protectedFilesOf } from '../../../../protected-files.js'

const stageOutcomesOf = ({ room, stage }) => {
  const outcomes = Array.isArray(room?.plan?.contract?.outcomes) ? room.plan.contract.outcomes : []
  const clauseIds = Array.isArray(stage?.clauseIds) ? stage.clauseIds : []
  return clauseIds.length === 0 ? outcomes : outcomes.filter(outcome => clauseIds.includes(outcome.id))
}

const allowedFilesOf = stage => new Set((Array.isArray(stage?.packages) ? stage.packages : [])
  .flatMap(pkg => (Array.isArray(pkg?.files) ? pkg.files : [])))

export const fastPathOf = ({
  room = null,
  stage = null,
  // 这一步的验证义务（含 risk/depth）：深度不是这里另判的，只读账本。
  obligations = null,
  acceptance = [],
  changedFiles = [],
  diff = '',
  unchecked = [],
} = {}) => {
  if (room?.workRound?.highRisk === true) return { ok: false, reason: 'high-risk' }
  if (Array.isArray(unchecked) && unchecked.length > 0) return { ok: false, reason: 'unchecked' }
  const outcomes = stageOutcomesOf({ room, stage })
  if (outcomes.length === 0) return { ok: false, reason: 'no-contract' }
  if (!Array.isArray(obligations) || obligations.length === 0) return { ok: false, reason: 'no-ledger' }
  // 高风险、语义、视觉、没有绑定收据的义务深度都不是 machine：这一步要人看。
  if (!obligations.every(item => item?.depth === 'machine' && item?.state === 'verified')) {
    return { ok: false, reason: 'not-machine' }
  }
  const checks = Array.isArray(acceptance) ? acceptance : []
  if (checks.length === 0) return { ok: false, reason: 'no-check' }
  // 和收据的绑定规则一致：跑绿，且要么不是空转通过，要么变异被杀死。
  const green = checks.every(item => (
    item?.status === 'passed' &&
    (item.vacuous !== true || item.mutation === 'killed')
  ))
  if (!green) return { ok: false, reason: 'check-not-green' }
  if (protectedFilesOf(changedFiles).length > 0) return { ok: false, reason: 'protected' }
  if (existingTestChangesOf({ files: changedFiles, diff }).length > 0) return { ok: false, reason: 'tests' }
  const allowed = allowedFilesOf(stage)
  if (allowed.size > 0 && !changedFiles.every(file => allowed.has(file))) return { ok: false, reason: 'outside' }
  return { ok: true, outcomes }
}
