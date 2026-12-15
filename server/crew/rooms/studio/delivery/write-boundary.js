// 执行官只写自己的工作包：平台按派发时的包和人一一对应，算出一回合允许改的文件。
// 包为空时不限制（老房间没有工作包）；单个执行官拿走这一步全部包。
import { isAbsolute, relative } from 'node:path'
import { workerIds } from '../../../room-members.js'
import { packageExecutorsOf } from '../../../../../shared/crew-proposal.js'

const normalize = (file, root = '') => {
  let value = String(file ?? '').trim().replace(/\\/g, '/')
  if (value === '') return ''
  if (root !== '' && isAbsolute(value)) value = relative(root, value).replace(/\\/g, '/')
  return value.replace(/^\.\//, '')
}

const filesOf = pkg => (Array.isArray(pkg?.files) ? pkg.files : []).map(file => normalize(file)).filter(Boolean)

// 派发时谁拿到哪一块：每个包一个人，按包顺序对应；只有一位执行官时他拿走全部包。
const assigneesOf = ({ room, stage, packages }) => {
  const workers = workerIds(room)
  const explicit = packageExecutorsOf(stage).filter(member => workers.includes(member))
  if (explicit.length > 0) return explicit
  const proposed = Array.isArray(stage?.assignees)
    ? stage.assignees.filter(member => workers.includes(member))
    : []
  const pool = proposed.length > 0 ? proposed : workers
  // 编排落在轮次上（房间字段可能没有）：读错地方会让并行阶段的写边界整个失效。
  const orchestration = room?.orchestration ?? room?.workRound?.orchestration
  if (orchestration !== 'parallel' || packages.length === 1) return pool.slice(0, 1)
  return pool.slice(0, packages.length)
}

// 修复回合的授权：平台点名要解的那几个冲突文件，就是这一回合的范围。
// 少了这一条，冲突里恰好有别人的文件时，唯一被派去修的人写它会被当越界退回去，永远合不上。
// 范围随这一次交接下发（`context.repairScope`），不从房间账本现推：账本会被别人的成功清掉。
const repairFilesFor = ({ scope, root }) => (Array.isArray(scope) ? scope : [])
  .map(file => normalize(file, root))
  // 冲突文件来自 git 的输出，都是仓库内的相对路径；`..` 之类的条目不能进白名单。
  .filter(file => file !== '' && !file.startsWith('..') && !isAbsolute(file))

// 返回这位执行官这一步允许改的相对路径；null 表示不限制。
// 这一拍谁拿到哪一块：并行按包顺序一一对应，一个人时拿走该步全部包。
// 写边界和交接账本（clauseIds）共用这一个映射，避免人和包错位。
export const packageOfWorker = ({ packages, assignees, memberId }) => {
  const list = Array.isArray(packages) ? packages.filter(Boolean) : []
  if (list.length === 0) return null
  const explicit = list.filter(item => typeof item?.executor === 'string' && item.executor !== '')
  if (explicit.length > 0) {
    const mine = list.filter(item => item.executor === memberId)
    if (mine.length === 0) return null
    return mine.length === 1 ? mine[0] : mine
  }
  if (!Array.isArray(assignees) || assignees.length <= 1) return list.length === 1 ? list[0] : list
  const at = assignees.indexOf(memberId)
  return at < 0 ? null : (list[at] ?? null)
}

export const clauseIdsOf = ({ packages, assignees, memberId }) => {
  const assigned = packageOfWorker({ packages, assignees, memberId })
  const list = Array.isArray(assigned) ? assigned : (assigned === null ? [] : [assigned])
  return [...new Set(list.flatMap(item => (Array.isArray(item?.clauseIds) ? item.clauseIds : [])).filter(Boolean))]
}

export const allowedFilesFor = ({ room, stage, memberId, root = '', scope = [] }) => {
  const packages = Array.isArray(stage?.packages) ? stage.packages.filter(Boolean) : []
  if (packages.length === 0) return null
  const assignees = assigneesOf({ room, stage, packages })
  if (!assignees.includes(memberId)) return null
  const mine = assignees.indexOf(memberId)
  const assigned = packageOfWorker({ packages, assignees, memberId })
  const allowed = Array.isArray(assigned) ? assigned.flatMap(filesOf) : filesOf(assigned)
  const normalized = [...new Set(allowed.map(file => normalize(file, root)).filter(Boolean))]
  if (normalized.length === 0) return null
  return [...new Set([
    ...normalized,
    ...repairFilesFor({ scope, root }),
  ])]
}

// 别的包已经认领的文件：辅助目录放行不能覆盖它们。
// 不这样，一个包只要在证明里引用 tools/，就能顺手写掉另一个包的 tools/check.mjs，
// 两个分支合并时在同一路径上撞车（真房第 33 轮）。
export const reservedFilesFor = ({ room, stage, memberId, root = '', scope = [] }) => {
  const packages = Array.isArray(stage?.packages) ? stage.packages.filter(Boolean) : []
  if (packages.length === 0) return []
  const assignees = assigneesOf({ room, stage, packages })
  if (!assignees.includes(memberId)) return []
  if (assignees.length <= 1) return []
  const explicit = packages.some(item => typeof item?.executor === 'string' && item.executor !== '')
  const mine = assignees.indexOf(memberId)
  const repairs = new Set(repairFilesFor({ scope, root }))
  return [...new Set([
    ...packages
      .filter((item, index) => (explicit ? item.executor !== memberId : index !== mine))
      .flatMap(filesOf)
      .map(file => normalize(file, root))
      .filter(Boolean),
  ])].filter(file => !repairs.has(file))
}

// 包里的路径可以是文件，也可以是目录（按前缀放行）。
// 证明的辅助脚本要写进工作包，和别的交付文件一样过写边界。
export const filesOutsidePackage = ({ files, allowed, reserved = [] }) => {
  if (!Array.isArray(allowed) || allowed.length === 0) return []
  // 别的包认领的路径永远不算“这次证明的一部分”：写它就是在写别人的交付物。
  const claimedByOther = file => reserved.some(item => (
    file === item || file.startsWith(`${item.replace(/\/+$/, '')}/`)
  ))
  return (Array.isArray(files) ? files : [])
    .map(file => normalize(file))
    .filter(file => {
      if (file === '') return false
      if (claimedByOther(file)) return true
      if (allowed.some(item => file === item || file.startsWith(`${item.replace(/\/+$/, '')}/`))) return false
      return true
    })
}

// git status --porcelain 里哪些是这一步新加的文件（未跟踪或已加入索引的 A）。
// 只有新文件能被证明“带上”；改已有文件仍然越界。
export const addedFilesOf = status => {
  if (typeof status !== 'string' || status.trim() === '') return []
  const added = []
  for (const line of status.split('\n')) {
    if (line.length < 4) continue
    const [index, worktree] = [line[0], line[1]]
    const file = normalize(line.slice(3).trim())
    if (file === '') continue
    if ((index === '?' && worktree === '?') || index === 'A') added.push(file)
  }
  return added
}

// 执行官当场申请扩包的放行：平台记在轮次上（scopeGrants），
// 交回时的写边界和回合中的看门人读同一份——放行只写一处，两处都认。
export const grantsOf = ({ room, stageIndex, memberId }) => {
  const list = room?.scopeGrants?.[stageIndex]?.[memberId]
  return Array.isArray(list) ? list.map(file => normalize(file)).filter(Boolean) : []
}

export const withGrants = (allowed, grants) => {
  if (!Array.isArray(allowed)) return allowed
  const extra = (Array.isArray(grants) ? grants : []).map(file => normalize(file)).filter(Boolean)
  if (extra.length === 0) return allowed
  return [...new Set([...allowed, ...extra])]
}
