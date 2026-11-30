// 执行官只写自己的工作包：平台按派发时的包和人一一对应，算出一回合允许改的文件。
// 包为空时不限制（老房间没有工作包）；单个执行官拿走这一步全部包。
import { isAbsolute, relative } from 'node:path'
import { packageProofFile, PROOF_DIR, PROOF_FILE } from '../../../../../shared/proof.js'
import { workerIds } from '../../../room-members.js'

const normalize = (file, root = '') => {
  let value = String(file ?? '').trim().replace(/\\/g, '/')
  if (value === '') return ''
  if (root !== '' && isAbsolute(value)) value = relative(root, value).replace(/\\/g, '/')
  return value.replace(/^\.\//, '')
}

const filesOf = pkg => (Array.isArray(pkg?.files) ? pkg.files : []).map(file => normalize(file)).filter(Boolean)
const isProofPath = file => file === PROOF_FILE || file === PROOF_DIR || file.startsWith(`${PROOF_DIR}/`)

// 派发时谁拿到哪一块：每个包一个人，按包顺序对应；只有一位执行官时他拿走全部包。
const assigneesOf = ({ room, stage, packages }) => {
  const workers = workerIds(room)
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
  // 证明不属于任何工作包，但每份证明分片只有一个主人：并行时只放行自己的那份。
  // 整目录放行会让一个执行官重写别人的分片，两条分支就在同一路径上撞车（真房演练：执行官 2 补写了 1.json）。
  return [...new Set([
    ...normalized,
    ...repairFilesFor({ scope, root }),
    PROOF_FILE,
    ...(assignees.length > 1 ? [packageProofFile(mine)] : [PROOF_DIR]),
  ])]
}

// 这个包自己认领了证明文件吗？认领了它就留在根目录（交付里那个名字的真正写者）；
// 没认领的包如果写了根证明，才需要挪成它这一包的分片，避免两个包撞同一路径。
export const ownsProofFileFor = ({ room, stage, memberId }) => {
  const packages = Array.isArray(stage?.packages) ? stage.packages.filter(Boolean) : []
  if (packages.length === 0) return false
  const assignees = assigneesOf({ room, stage, packages })
  if (!assignees.includes(memberId)) return false
  const selected = assignees.length > 1
    ? [packages[assignees.indexOf(memberId)]].filter(Boolean)
    : packages
  return selected.some(pkg => filesOf(pkg).some(isProofPath))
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
  const mine = assignees.indexOf(memberId)
  const repairs = new Set(repairFilesFor({ scope, root }))
  return [...new Set([
    ...packages
      .filter((_pkg, index) => index !== mine)
      .flatMap(filesOf)
      .map(file => normalize(file, root))
      .filter(Boolean),
    // 别人的证明分片也归别人：它常被证明正文点名，不点名就会按“辅助文件”放行。
    ...assignees.map((_id, index) => index).filter(index => index !== mine).map(packageProofFile),
  ])].filter(file => !repairs.has(file))
}

// 包里的路径可以是文件，也可以是目录（按前缀放行）。
// 证明的辅助脚本是例外：只有“这一步新加的文件 + 证明正文点名引用”才算这一步的一部分。
// 修改已有文件、没被证明引用的新文件，仍然按越界处理；别的包认领的文件永远不算辅助文件。
export const filesOutsidePackage = ({ files, allowed, added, proofText, reserved = [] }) => {
  if (!Array.isArray(allowed) || allowed.length === 0) return []
  const addedSet = Array.isArray(added) ? new Set(added.map(file => normalize(file))) : null
  // git status 默认把一整个新目录收成一行（`?? test/`）：目录里的每个新文件都算新加，
  // 不认这一条，执行官新写的 test/ 会被当成“没证明的改动”退回（真房：证明点名了也照样退回）。
  const addedDirs = addedSet === null ? [] : [...addedSet].filter(file => file.endsWith('/'))
  const isAdded = file => addedSet !== null && (addedSet.has(file) || addedDirs.some(dir => file.startsWith(dir)))
  const referenced = file => typeof proofText === 'string' && proofText !== '' && proofText.includes(file)
  // 证明点名的新文件，或包里被证明点名去执行的文件的所在目录，就是这个证明的辅助目录：
  // 证明往往只有一条入口（比如包里的 tools/check.mjs），入口再 import 同目录的辅助脚本；
  // 那些辅助脚本没法一个个点名，但同样是证明的一部分。
  const dirOf = file => (file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '')
  const named = [
    ...(Array.isArray(added) ? added : []).map(file => normalize(file)),
    ...(Array.isArray(allowed) ? allowed : []).map(file => normalize(file)),
  ].filter(file => file !== '' && referenced(file) && !file.startsWith(PROOF_DIR))
  const supportDirs = new Set(named.map(dirOf).filter(dir => dir !== ''))
  // 别的包认领的路径永远不算“这次证明的一部分”：写它就是在写别人的交付物。
  const claimedByOther = file => reserved.some(item => (
    file === item || file.startsWith(`${item.replace(/\/+$/, '')}/`)
  ))
  return (Array.isArray(files) ? files : [])
    .map(file => normalize(file))
    .filter(file => {
      if (file === '') return false
      if (allowed.some(item => file === item || file.startsWith(`${item.replace(/\/+$/, '')}/`))) return false
      if (claimedByOther(file)) return true
      if (isAdded(file) && referenced(file)) return false
      // 只放行“新加”的辅助文件；改已有文件仍然越界。
      if (isAdded(file)) {
        const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : ''
        if (dir !== '' && supportDirs.has(dir)) return false
      }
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
