// 平台执行执行官随 submit_work 交回的证明：在一次性副本里跑，记录退出码和输出。
// 证明只回答一件事——「这份交付能不能重跑」：entry 跑绿，额外的 steps 也跑绿。
// 它不对账契约要求，那是验收员的复核；平台不解析语义，只看退出码。
// 平台只执行自己支持的类型；不支持的 evidence 原样留给验收员或人。
import { createHash } from 'node:crypto'
import { normalizeProof, proofSupported } from '../../../../../shared/proof.js'
import { redactSecrets } from '../../../../../shared/secrets.js'
import { CHECK_ORIGINS, runCheck } from '../checks/runner.js'
import { proofManifestProblem } from '../../../../../shared/proof-manifest.js'
import { workspaceOf } from '../runtime/workspace.js'

const OUTPUT_LIMIT = 8_000

const tail = text => String(text ?? '').slice(-OUTPUT_LIMIT)

// 证明只能用交付里有的东西。成员私有目录（.lodge/）不随交付走，干净副本里没有；
// 辅助脚本要放进仓库（例如 tools/）或写成内联命令。
const PRIVATE_SUPPORT = /(^|[\s"'=])(?:\.lodge[\\/]|\/\.lodge\/)/i
const proofUsesPrivateSupport = proof => [proof.entry, ...proof.steps.map(step => step?.run)]
  .some(command => typeof command === 'string' && PRIVATE_SUPPORT.test(command))

const execute = async (command, cwd) => {
  const result = await runCheck({ origin: CHECK_ORIGINS.delivered, command, cwd })
  return {
    exit: result.exit,
    timedOut: result.status === 'timeout',
    output: redactSecrets(tail(result.output)),
    durationMs: result.durationMs,
    // 原始标准输出只留指纹；完整输出在 output 的裁剪尾部里。
    stdoutHash: `sha256:${createHash('sha256').update(String(result.stdout ?? '')).digest('hex')}`,
  }
}

const baselineStatusOf = result => (
  result.status === 'unknown' ? 'unknown' : result.timedOut ? 'timeout' : result.exit === 0 ? 'passed' : result.exit === null ? 'error' : 'failed'
)

const unsupportedOf = ({ proof, at, error = '' }) => ({
  status: 'unsupported',
  at,
  kind: proof?.kind ?? '',
  ...(typeof proof?.summary === 'string' && proof.summary !== '' ? { summary: proof.summary } : {}),
  ...(error === '' ? {} : { error }),
  entry: '',
})

// baseRef 是这一步开始前的版本：行为要变的步骤，证明在改动前必须失败（说明它绑定了这次改动）；
// 行为不变的步骤（重构、保持兼容）允许前后都过，靠 behavior 说清楚。
export const runProof = async ({ room, ref = null, baseRef = null, behavior = 'change', provider = null, proof = null }) => {
  const at = new Date().toISOString()
  if (proof === null || proof === undefined) return { status: 'missing', at, entry: '' }
  const normalized = normalizeProof(proof)
  if (normalized === null) return { status: 'invalid', at, entry: '', error: '证明格式不对' }
  // 平台只执行 command；其他类型保留原样，交给验收员或人。
  if (!proofSupported(normalized)) return unsupportedOf({ proof: normalized, at })
  const manifestProblem = proofManifestProblem(normalized)
  if (manifestProblem !== '') return { status: 'invalid', at, entry: '', error: manifestProblem }
  if (proofUsesPrivateSupport(normalized)) {
    return {
      status: 'invalid',
      at,
      entry: '',
      error: '证明引用了成员私有目录（.lodge/）；辅助文件要随交付走（例如 tools/），不能放在不随交付走的目录里',
    }
  }
  if (room === null || typeof room?.repoPath !== 'string' || room.repoPath === '') {
    return { status: 'missing', at, entry: normalized.entry, kind: normalized.kind }
  }
  const workspace = provider ?? workspaceOf(room)
  if (typeof workspace.isolatedCopy !== 'function') {
    return unsupportedOf({ proof: normalized, at, error: '这个工作区不能复制执行' })
  }
  // 普通目录的 isolatedCopy 不认 ref；拿当前副本当 baseline 会把证明误判成 weak。
  const supportsBaseRef = workspace.capabilities?.().vcs === 'git'
  let copy = null
  let base = null
  try {
    copy = workspace.isolatedCopy({ source: room.repoPath, ref })
    if (supportsBaseRef && typeof baseRef === 'string' && baseRef !== '') {
      try {
        base = workspace.isolatedCopy({ source: room.repoPath, ref: baseRef })
      } catch {
        base = null
      }
    }
    const result = await execute(normalized.entry, copy.path)
    const baseline = base === null
      ? { status: 'unknown', exit: null, timedOut: false }
      : await execute(normalized.entry, base.path)
    const entries = [{
      kind: normalized.kind,
      entry: normalized.entry,
      status: result.exit === 0 && !result.timedOut ? 'verified' : 'failed',
      exit: result.exit,
      timedOut: result.timedOut,
      output: result.output,
      durationMs: result.durationMs,
      stdoutHash: result.stdoutHash,
      baseline: baselineStatusOf(baseline),
    }]
    const steps = []
    for (const step of normalized.steps) {
      const run = await execute(step.run, copy.path)
      steps.push({
        kind: normalized.kind,
        run: step.run,
        outcomes: step.outcomes ?? [],
        status: run.exit === 0 && !run.timedOut ? 'verified' : 'failed',
        exit: run.exit,
        timedOut: run.timedOut,
        output: String(run.output ?? '').slice(-2_000),
        durationMs: run.durationMs,
        stdoutHash: run.stdoutHash,
      })
    }
    // 平台只把声明了 outcome 的 step 映射成验收检查；没声明的仍跑，只算证明。
    const outcomeChecks = steps.flatMap(item => (item.outcomes ?? []).map(outcomeId => ({
      outcomeId,
      command: item.run,
    })))
    const failedSteps = steps.filter(item => item.status !== 'verified')
    return {
      status: entries[0].status === 'verified' && failedSteps.length === 0 ? 'verified' : 'failed',
      at,
      kind: normalized.kind,
      entry: normalized.entry,
      entries,
      steps,
      outcomeChecks,
      ...(failedSteps.length === 0
        ? {}
        : { error: `证明的 step 没跑绿：${failedSteps.slice(0, 3).map(item => item.run).join('；')}` }),
      behavior,
      // 行为要变的一步：证明入口在改动前也绿，就没有绑定这次改动。
      weak: behavior !== 'preserve' && entries.some(item => item.baseline === 'passed'),
      exit: entries[0].exit,
      timedOut: entries[0].timedOut,
      output: entries[0].output,
      durationMs: [...entries, ...steps].reduce((sum, item) => sum + (item.durationMs ?? 0), 0),
    }
  } catch (error) {
    return { status: 'error', at, entry: normalized.entry, kind: normalized.kind, error: String(error?.message ?? error).slice(0, 500) }
  } finally {
    for (const item of [copy, base]) {
      if (item !== null && typeof workspace.removeIsolatedCopy === 'function') {
        try { workspace.removeIsolatedCopy({ source: room.repoPath, copy: item }) } catch {}
      }
    }
  }
}

// 多个执行官的证明各自是证据；平台在同一个交付副本上逐条跑，合并成一份事实。
export const runProofs = async ({ proofs = [], ...args } = {}) => {
  const runs = []
  for (const proof of Array.isArray(proofs) ? proofs : []) {
    runs.push(await runProof({ ...args, proof }))
  }
  if (runs.length === 0) return { status: 'missing', at: new Date().toISOString(), entry: '' }
  const unsupported = runs.filter(run => run.status === 'unsupported')
  const supported = runs.filter(run => run.status !== 'unsupported')
  if (supported.length === 0) {
    return {
      status: 'unsupported',
      at: new Date().toISOString(),
      kind: unsupported.map(run => run.kind).filter(Boolean).join('、'),
      unsupported,
      entry: '',
    }
  }
  const failed = supported.find(run => run.status === 'failed')
  const errored = supported.find(run => run.status === 'invalid' || run.status === 'error' || run.status === 'missing')
  const entries = supported.flatMap(run => run.entries ?? [])
  const steps = supported.flatMap(run => run.steps ?? [])
  const outcomeChecks = supported.flatMap(run => run.outcomeChecks ?? [])
  const status = failed !== undefined
    ? 'failed'
    : errored !== undefined
      ? errored.status
      : 'verified'
  return {
    status,
    at: new Date().toISOString(),
    kind: [...new Set(supported.map(run => run.kind).filter(Boolean))].join('、'),
    entry: supported[0]?.entry ?? '',
    entries,
    steps,
    outcomeChecks,
    ...(failed?.error === undefined ? {} : { error: failed.error }),
    ...(unsupported.length === 0 ? {} : { unsupported }),
    weak: supported.some(run => run.weak === true),
    exit: supported[0]?.exit ?? null,
    timedOut: supported.some(run => run.timedOut === true),
    output: supported.map(run => run.output ?? '').filter(Boolean).join('\n'),
    durationMs: supported.reduce((sum, run) => sum + (run.durationMs ?? 0), 0),
  }
}
