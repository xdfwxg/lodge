// 契约质量门只回答一件事：这份合同能不能直接开工，还是必须有人先看过。
// 规则是机械的，不看模型怎么说；命中就必须人批，自动批准不算数。
import { protectedFilesOf } from '../../../protected-files.js'

const packagesOf = stages => (Array.isArray(stages) ? stages : [])
  .flatMap(stage => (Array.isArray(stage?.packages) ? stage.packages : []))

const filesOf = stages => packagesOf(stages)
  .flatMap(pkg => (Array.isArray(pkg?.files) ? pkg.files : []))

// 高风险契约：
// - 会改受保护文件（依赖/锁文件/CI/环境配置）：一步写错影响整台机器；
// - 有要求只能由人判断：合同把一条要求交给了人，人得先认下这套验收方式。
// “同一阶段多个工作包并行”是执行风险，由两位验收员挡住，不算契约风险。
// 脚本/评测房间同样适用：高风险合同不会自己开工，人要看过。
export const contractApprovalRequiredOf = ({ contract = null, stages = [] } = {}) => {
  const reasons = []
  const protectedFiles = protectedFilesOf(filesOf(stages))
  if (protectedFiles.length > 0) {
    reasons.push(`会改受保护文件：${protectedFiles.slice(0, 3).join('、')}`)
  }
  const humanOnly = (Array.isArray(contract?.outcomes) ? contract.outcomes : [])
    .filter(outcome => outcome?.acceptance?.kind === 'judgment')
  if (humanOnly.length > 0) {
    reasons.push(`有 ${humanOnly.length} 条要求只能由人判断`)
  }
  return { required: reasons.length > 0, reasons }
}

export const contractApprovalTextOf = reasons => (
  `这份合同需要你确认后才能开工：${(Array.isArray(reasons) ? reasons : []).join('；')}。`
)
