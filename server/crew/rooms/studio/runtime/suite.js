// 项目级验收套件：这一轮真正绑定了改动的检查留下来，下个任务先看。
// 绑定的定义只有一条：不 vacuous，或者把实现退回后会红（执行官写的检查常带新测试，属后者）。
// 契约给的例子一起留下：同一个例子再出现时，它就是一句现成的判据。
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { EXAMPLE_RED } from '../acceptance/proofs.js'
import { MAX_EXAMPLES } from '../../../../../shared/contract.js'

const LIMIT = 40

const suiteDir = () => resolve(process.env.LODGE_ACCEPTANCE_DIR ?? join(process.cwd(), '.data', 'acceptance'))
const fileOf = projectId => join(suiteDir(), `${String(projectId).replace(/[^a-zA-Z0-9_-]/g, '_')}.json`)

const clean = value => (typeof value === 'string' ? value.trim().slice(0, 300) : '')

export const readAcceptanceSuite = projectId => {
  if (typeof projectId !== 'string' || projectId === '') return []
  try {
    const parsed = JSON.parse(readFileSync(fileOf(projectId), 'utf8'))
    return Array.isArray(parsed?.checks)
      ? parsed.checks.filter(item => clean(item?.statement) !== '' && clean(item?.command) !== '').slice(-LIMIT)
      : []
  } catch {
    return []
  }
}

// 一次复核通过后调用：只收真正能红的检查，按“要求 + 命令”去重。
export const rememberAcceptanceChecks = ({ projectId, checks = [] }) => {
  if (typeof projectId !== 'string' || projectId === '') return []
  const next = readAcceptanceSuite(projectId)
  const seen = new Set(next.map(item => `${clean(item.statement)}\u0000${clean(item.command)}`))
  for (const check of Array.isArray(checks) ? checks : []) {
    // 通过且绑定的检查留下；跑红的检查更要留下——它刚抓到过东西。
    if (check?.status !== 'passed' && check?.status !== 'failed') continue
    if (check?.vacuous === true && check?.mutation !== 'killed') continue
    // 放过了和契约例子矛盾的实现：这条检查没盯住那句要求，不能当项目验收。
    if (EXAMPLE_RED(check)) continue
    const statement = clean(check.statement ?? check.id)
    const command = clean(check.command)
    if (statement === '' || command === '') continue
    const key = `${statement}\u0000${command}`
    if (seen.has(key)) {
      // 重新验证过：挪到末尾。满了以后淘汰的是最久没被验证的那条。
      const index = next.findIndex(item => `${clean(item.statement)}\u0000${clean(item.command)}` === key)
      if (index >= 0) next.push(next.splice(index, 1)[0])
      continue
    }
    seen.add(key)
    const examples = (Array.isArray(check?.examples) ? check.examples : [])
      .map(example => ({ input: clean(example?.input), expect: clean(example?.expect) }))
      .filter(example => example.input !== '' && example.expect !== '')
      .slice(0, MAX_EXAMPLES)
    next.push({
      statement,
      command,
      ...(examples.length === 0 ? {} : { examples }),
      keptAt: Date.now(),
    })
  }
  // 满了以后丢最旧的：刚验证过的检查更值钱。
  const kept = next.slice(-LIMIT)
  try {
    mkdirSync(dirname(fileOf(projectId)), { recursive: true })
    const temp = `${fileOf(projectId)}.tmp`
    writeFileSync(temp, `${JSON.stringify({ version: 1, checks: kept }, null, 2)}\n`)
    renameSync(temp, fileOf(projectId))
  } catch {}
  return kept
}

// 项目没了（房间删了），它留在项目级的验收套件也一起走。
export const forgetAcceptanceSuite = projectId => {
  if (typeof projectId !== 'string' || projectId === '') return false
  try {
    rmSync(fileOf(projectId), { force: true })
    return true
  } catch {
    return false
  }
}
