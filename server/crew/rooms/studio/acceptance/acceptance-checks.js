// 契约里能亲眼看到的要求，由执行官在交回时给一条命令，平台在交付副本里跑。
// 平台只看退出码，不解析语义：命令是不是真的能证明这次改动，用起点和变异两次跑法来判。
// 判不了的部分留给验收员（judgment）。
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { redactSecrets } from '../../../../../shared/secrets.js'
import { reworkFloor } from '../../../../../shared/attempt.js'
import { isTestPath } from '../../../protected-files.js'
import { CHECK_ORIGINS, runCheck } from '../checks/runner.js'
import { workspaceOf } from '../runtime/workspace.js'

const OUTPUT_LIMIT = 4_000

const outcomeIndex = room => new Map(
  (Array.isArray(room?.plan?.contract?.outcomes) ? room.plan.contract.outcomes : [])
    .map(outcome => [outcome?.id, outcome]),
)

// 这一步的检查来自执行官交回的证据，不来自契约：规划师只说“怎么算做到”。
// 只认最后一次重做之后的证据；同一个要求的多条命令都留着，全绿才算这条做到。
export const evidenceChecksOf = ({ messages, room, stageIndex = 0 }) => {
  const outcomes = outcomeIndex(room)
  const stage = room?.stages?.[stageIndex]
  const ids = new Set(Array.isArray(stage?.clauseIds) ? stage.clauseIds : [])
  const floor = reworkFloor(messages, stageIndex)
  // 契约被规划师改成“要检查证明”之后，这条要求之前交过的命令不再算数，等新的那条。
  const checkFloors = room?.checkFloors ?? {}
  const seen = new Set()
  const checks = []
  for (const message of Array.isArray(messages) ? messages : []) {
    if (message?.kind !== 'evidence') continue
    if ((message.meta?.stage ?? 0) !== stageIndex) continue
    if ((message.seq ?? 0) <= floor) continue
    for (const item of Array.isArray(message.meta?.checks) ? message.meta.checks : []) {
      const id = typeof item?.outcomeId === 'string' ? item.outcomeId.trim() : ''
      const command = typeof item?.command === 'string' ? item.command.trim() : ''
      if (id === '' || command === '') continue
      if (ids.size > 0 && !ids.has(id)) continue
      if (outcomes.get(id)?.acceptance?.kind !== 'evidence') continue
      const since = Number(checkFloors[id] ?? 0)
      if (since > 0 && (message.ts ?? 0) < since) continue
      const key = `${id}\n${command}`
      if (seen.has(key)) continue
      seen.add(key)
      const outcome = outcomes.get(id)
      checks.push({
        id,
        statement: typeof outcome?.statement === 'string' ? outcome.statement : '',
        command,
        // 契约给的例子跟着检查走：复核显示、项目套件沉淀都读同一份。
        ...(outcome?.acceptance?.examples === undefined ? {} : { examples: outcome.acceptance.examples }),
      })
    }
  }
  return checks
}

// 这一步是 evidence 的要求里，还没有检查的那几条。
export const uncheckedOutcomesOf = ({ messages, room, stageIndex = 0 }) => {
  const stage = room?.stages?.[stageIndex]
  const ids = Array.isArray(stage?.clauseIds) ? stage.clauseIds : []
  const outcomes = outcomeIndex(room)
  const supplied = new Set(evidenceChecksOf({ messages, room, stageIndex }).map(check => check.id))
  return ids.filter(id => outcomes.get(id)?.acceptance?.kind === 'evidence' && !supplied.has(id))
}

const resultOf = (check, fields) => ({
  id: check.id,
  statement: check.statement,
  command: check.command,
  ...(check.examples === undefined ? {} : { examples: check.examples }),
  ...fields,
})

// 契约里的例子不是给验收员看的展示品：平台在交付副本里原样跑这个输入，
// 把标准输出和它应得的输出比。这是契约自己那份证明，和执行官交回的检查各算各的。
// 只有“跑起来了、输出不对”才是红；跑不起来（命令写错、环境不认）只记事实，
// 让验收员判断是例子本身写错了（契约问题，交规划师）还是交付缺东西。
const PROBE_LIMIT = 600
const normalizedOutput = value => String(value ?? '').replace(/\r\n/g, '\n').trim()

const probeExample = async ({ example, cwd, runCommand = runCheck }) => {
  const input = typeof example?.input === 'string' ? example.input.trim() : ''
  if (input === '') return null
  const run = await runCommand({ origin: CHECK_ORIGINS.contract, cwd, command: input })
  const expect = normalizedOutput(example?.expect)
  const actualFull = normalizedOutput(run.stdout)
  const probe = {
    input,
    status: run.status === 'passed'
      ? (actualFull === expect ? 'matched' : 'mismatched')
      : 'unrunnable',
    expect,
    actual: actualFull.slice(0, PROBE_LIMIT),
    exit: Number.isInteger(run.exit) ? run.exit : null,
  }
  if (probe.status === 'unrunnable') probe.output = String(run.output ?? '').slice(-PROBE_LIMIT)
  return probe
}

// 一组例子里，只要有一条没对上就是没做到；一条都跑不起来只记事实。
// 汇总和明细都留下来：复核只读汇总，提示词和判定理由要列出具体是哪条。
const probesOf = async (examples, cwd, runCommand = runCheck) => {
  const probes = []
  for (const example of examples ?? []) {
    const probe = await probeExample({ example, cwd, runCommand })
    if (probe !== null) probes.push(probe)
  }
  return probes
}

const summaryOfProbes = probes => {
  if (probes.length === 0) return null
  const failed = probes.filter(probe => probe.status === 'mismatched')
  const unrunnable = probes.filter(probe => probe.status === 'unrunnable')
  const status = failed.length > 0 ? 'mismatched' : unrunnable.length === probes.length ? 'unrunnable' : 'matched'
  return {
    status,
    total: probes.length,
    matched: probes.filter(probe => probe.status === 'matched').length,
    // 红的时候把没对上的那几条原样带上：期望、实际、输入。
    failures: failed.map(probe => ({ input: probe.input, expect: probe.expect, actual: probe.actual })),
  }
}

// 改契约时先验一遍例子：返回逐条结果（matched / mismatched / unrunnable）。
export const probeExamples = async ({ examples, cwd, runCommand = runCheck }) =>
  summaryOfProbes(await probesOf(examples, cwd, runCommand))

const runAll = async (checks, cwd, origin, runCommand = runCheck) => {
  const results = []
  for (const check of checks) {
    const run = await runCommand({ origin, cwd, command: check.command })
    results.push({
      origin: run.origin,
      command: check.command,
      status: run.status,
      exit: Number.isInteger(run.exit) ? run.exit : null,
      output: redactSecrets(String(run.output ?? '').slice(-OUTPUT_LIMIT)),
      durationMs: Number.isInteger(run.durationMs) ? run.durationMs : 0,
    })
  }
  return results
}

// 在候选提交的干净副本里跑；改了实现才可能由红转绿，这才叫绑定这次交付。
// 行为要变的步骤再跑两种已知缺陷：
//   1. 退回改动前（整个改动没发生）；
//   2. 只退回实现、保留交付里的测试（实现坏了，测试还全绿 → 这条检查抓不住缺陷）。
// 两边都绿、或实现坏了还绿，都说明它测不到这次交付，只当事实交给验收员。
export const runAcceptance = async ({ checks = [], room, ref = null, baseRef = null, behavior = 'change', changedFiles = [], runCommand = runCheck }) => {
  if (checks.length === 0) return []
  const source = typeof room?.sourceRepo === 'string' && room.sourceRepo !== '' ? room.sourceRepo : room?.repoPath
  const workspace = workspaceOf(room)
  if (typeof source !== 'string' || source === '' || typeof workspace.isolatedCopy !== 'function') {
    return checks.map(check => resultOf(check, { status: 'unsupported', exit: null, output: '', baseline: 'unknown', mutation: 'unknown' }))
  }
  let copy = null
  let base = null
  let mutated = null
  try {
    copy = workspace.isolatedCopy({ source, ref })
    const current = await runAll(checks, copy.path, CHECK_ORIGINS.contract, runCommand)
    // 例子跑在同一份交付副本上：验收员看到的期望输出，就是平台比对的那份。
    const probes = []
    for (const check of checks) {
      probes.push(check.examples === undefined ? null : await probesOf(check.examples, copy.path, runCommand))
    }
    let baseline = checks.map(() => ({ status: 'unknown', exit: null, output: '' }))
    if (behavior !== 'preserve' && typeof baseRef === 'string' && baseRef !== '') {
      try {
        // 缺陷一：把交付退回改动前，等于“这次改动没发生”。
        base = workspace.isolatedCopy({ source, ref: baseRef })
        baseline = await runAll(checks, base.path, CHECK_ORIGINS.probe, runCommand)
      } catch {
        base = null
      }
    }
    // 缺陷二：只退回实现文件，保留交付里的测试。真正的变异测试：
    // 实现坏了、测试仍全绿，说明检查抓不住缺陷，不算检查。
    let mutation = checks.map(() => ({ status: 'unknown' }))
    const implementation = (Array.isArray(changedFiles) ? changedFiles : [])
      .filter(file => typeof file === 'string' && file.trim() !== '' && !isTestPath(file))
    if (base !== null && behavior !== 'preserve' && implementation.length > 0) {
      try {
        mutated = workspace.isolatedCopy({ source, ref })
        const root = resolve(mutated.path)
        for (const file of implementation) {
          const target = resolve(root, file)
          if (target !== root && !target.startsWith(`${root}/`)) continue
          const from = resolve(base.path, file)
          if (existsSync(from)) {
            mkdirSync(dirname(target), { recursive: true })
            copyFileSync(from, target)
          } else {
            rmSync(target, { force: true })
          }
        }
        mutation = await runAll(checks, mutated.path, CHECK_ORIGINS.probe, runCommand)
      } catch {
        mutated = null
      }
    }
    return checks.map((check, index) => {
      const run = current[index]
      // 改动前也绿：这条检查单独说明不了这次改动。
      const vacuous = behavior !== 'preserve' && run.status === 'passed' && baseline[index].status === 'passed'
      const mutationStatus = mutation[index]?.status === 'passed'
        ? 'survived'
        : mutation[index]?.status === 'failed' ? 'killed' : 'unknown'
      return resultOf(check, {
        status: run.status,
        exit: run.exit,
        output: run.output,
        durationMs: run.durationMs,
        baseline: baseline[index].status,
        mutation: mutationStatus,
        ...(probes[index] === null || probes[index] === undefined || probes[index].length === 0
          ? {}
          : { exampleProbes: probes[index], exampleProbe: summaryOfProbes(probes[index]) }),
        ...(vacuous ? { vacuous: true } : {}),
      })
    })
  } catch (error) {
    const reason = redactSecrets(String(error?.message ?? error).slice(0, 500))
    return checks.map(check => resultOf(check, { status: 'error', exit: null, output: reason, baseline: 'unknown', mutation: 'unknown' }))
  } finally {
    for (const item of [copy, base, mutated]) {
      if (item !== null && typeof workspace.removeIsolatedCopy === 'function') {
        try { workspace.removeIsolatedCopy({ source, copy: item }) } catch {}
      }
    }
  }
}
