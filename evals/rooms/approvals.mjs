// 评测房自己只替一类操作拍板：删临时目录。其余动作仍留给真人。
// 夜里跑评测时，执行官常先建一个临时副本、最后删掉；这不是产品里的真实外部动作。
// 安全边界：命令里的每一条删除都必须落在系统临时目录（/tmp 或 os.tmpdir()），
// 或者删的是同一命令里 mktemp -d 创建的变量。读、cd、rsync 到别处的路径不影响。
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'

const tempRoots = () => {
  const roots = new Set(['/tmp'])
  const dir = tmpdir()
  roots.add(dir)
  try { roots.add(realpathSync(dir)) } catch {}
  return [...roots]
}

// 临时根目录本身不是清理对象：只放行它下面的路径。
const underTemp = (path, roots = tempRoots()) => (
  roots.some(root => path.startsWith(`${root.replace(/\/+$/, '')}/`))
)

const safePath = (path, roots) => (
  typeof path === 'string' &&
  path.startsWith('/') &&
  !path.split('/').includes('..') &&
  underTemp(path, roots)
)

// `rm`/`rm -rf` 后面真正被删的参数；只认简单的空格分隔，复杂 shell 表达式一律不拍板。
// 每个 rm 带上它出现之前的变量状态：先删、后 mktemp 不能倒过来给前面的删除作保。
const deleteArgsOf = command => {
  const deletes = []
  for (const match of command.matchAll(/(?:^|[;&|]\s*|\s)rm\s+((?:-[A-Za-z]+\s+)*)([^;&|\n]+)/g)) {
    const args = match[2].trim().split(/\s+/).filter(Boolean)
    deletes.push({ args, vars: tempVarsBefore(command, match.index) })
  }
  return deletes
}

// 同一命令里用 mktemp -d 创建的变量：`TMP=$(mktemp -d)`；删除时写成 $TMP 或 "${TMP}"。
// 只要有同名变量被赋成别的东西（哪怕在 mktemp 之后），就不能把它当临时目录。
const assignmentPattern = /\b([A-Za-z_][A-Za-z0-9_]*)=(\$\(\s*mktemp\s+-d\b[^)]*\)|"[^"]*"|'[^']*'|[^\s;&|]+)/g
const tempVarsBefore = (command, index) => {
  const vars = new Set()
  for (const match of command.slice(0, index).matchAll(assignmentPattern)) {
    if (/^\$\(\s*mktemp\s+-d\b/.test(match[2])) vars.add(match[1])
    else vars.delete(match[1])
  }
  return vars
}

const isTempVar = (word, vars) => vars.size > 0 && (
  [...vars].some(name => word === `$${name}` || word === `"$${name}"` || word === `"\${${name}}"`)
)

export const isTempDeleteApproval = approval => {
  if (approval === null || typeof approval !== 'object') return false
  if (approval.state !== 'pending' || approval.kind !== 'delete') return false
  const command = String(approval.command ?? '')
  if (command.trim() === '') return false
  const roots = tempRoots()
  const target = String(approval.target ?? '')
  // 审批卡上的 target 是工具报的删除对象；不在临时目录就不能拍板。
  if (target !== '' && !safePath(target, roots)) return false
  const deletes = deleteArgsOf(command)
  if (deletes.length === 0) return target !== '' && safePath(target, roots)
  return deletes.every(({ args, vars }) => (
    args.every(word => safePath(word.replace(/^["']|["']$/g, ''), roots) || isTempVar(word, vars))
  ))
}
