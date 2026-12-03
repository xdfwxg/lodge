import { clauseIdOf } from './contract.js'

// 交回的证明：一类是平台支持并执行的命令，其他类型只作为证据交给验收员或人。
// 证明不是工作区文件，随 submit_work 的结构化提交走。
export const PROOF_VERSION = 1
export const PROOF_KIND = Object.freeze({
  command: 'command',
})
// 平台当前只执行命令。别的 kind 不拒绝，标成 unsupported 交给验收员/人。
export const SUPPORTED_PROOF_KINDS = new Set([PROOF_KIND.command])
// 命令可以是一条长管道或 node -e；截断命令等于把它改成另一条坏命令，
// 所以超长时宁可当“没有证明”，也不执行半条。
export const PROOF_ENTRY_LIMIT = 2_000

const command = value => {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  return trimmed === '' || trimmed.length > PROOF_ENTRY_LIMIT ? '' : trimmed
}

const stepsOf = value => (Array.isArray(value) ? value : [])
  .map(item => {
    const run = command(typeof item === 'string' ? item : item?.run)
    if (run === '') return null
    const outcomes = (Array.isArray(item?.outcomes) ? item.outcomes : [])
      .map(outcome => (typeof outcome === 'string' ? clauseIdOf(outcome) : ''))
      .filter(Boolean)
    return { run, outcomes: [...new Set(outcomes)] }
  })
  .filter(Boolean)
  .slice(0, 8)

const kindOf = value => (typeof value === 'string' ? value.trim().toLowerCase().slice(0, 40) : '')

// 证明只定义一次：submit_work 收、gate-context 给执行官看、证据和复核都读它。
// command 必须有入口命令；其他类型保留 kind 和说明，平台不执行。
export const normalizeProof = value => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const kind = kindOf(value.kind)
  if (kind === '') return null
  if (kind === PROOF_KIND.command) {
    const entry = command(value.entry)
    if (entry === '') return null
    return { version: PROOF_VERSION, kind, entry, steps: stepsOf(value.steps) }
  }
  const summary = typeof value.summary === 'string' ? value.summary.trim().slice(0, 1000) : ''
  const note = typeof value.note === 'string' ? value.note.trim().slice(0, 1000) : ''
  return {
    version: PROOF_VERSION,
    kind,
    ...(summary === '' ? {} : { summary }),
    ...(note === '' ? {} : { note }),
  }
}

export const proofSupported = proof => SUPPORTED_PROOF_KINDS.has(proof?.kind)

// 证明里的命令：用于检查辅助文件有没有随交付走。
export const proofCommandsOf = proof => proofSupported(proof)
  ? [proof.entry, ...(proof.steps ?? []).map(step => step.run)].filter(Boolean)
  : []

// 旧式的证明文件路径不再交付；规划里出现时按“证明不是工作包文件”拒绝。
export const isProofPath = file => (
  file === 'lodge-proof.json' ||
  file === 'lodge-proof' ||
  String(file).startsWith('lodge-proof/')
)

// 证明格式只定义一次：成员工作区里的 .crew/gate-context.json 直接带这一份。
// 执行官先读的是门禁上下文，不是提示词末尾；格式放在它读的那份文件里，才不会靠猜。
export const proofSpecOf = () => ({
  kind: PROOF_KIND.command,
  entry: '一条能重跑的命令',
  steps: [{
    run: '另一条能重跑的命令',
    outcomes: ['c1'],
  }],
  note: '通过 lodge_gate_submit_work 的 proof 字段交回，平台在干净副本里跑；证明和辅助脚本只能读交付仓库里的文件。',
})
