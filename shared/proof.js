// 交付自带的证明：工作区根目录的 lodge-proof.json。
// 一条能重跑的命令（`entry`），加上可选的 steps；每条 step 用 outcomes 声明它证明的契约要求，
// 平台在交付副本里跑它，并把结果映射到验收。
export const PROOF_FILE = 'lodge-proof.json'
// 并行阶段一个工作包一份证明：根目录的 lodge-proof.json 只留给单包阶段。
export const PROOF_DIR = 'lodge-proof'
export const packageProofFile = index => `${PROOF_DIR}/${index + 1}.json`
// 证明清单是交付的一部分，不是工作包里的文件：执行官随交付写，规划师不规划它。
export const isProofPath = file => file === PROOF_FILE || file === PROOF_DIR || String(file).startsWith(`${PROOF_DIR}/`)

// 证明格式只定义一次：成员工作区里的 .crew/gate-context.json 直接带这一份。
// 执行官先读的是门禁上下文，不是提示词末尾；格式放在它读的那份文件里，才不会靠猜。
export const proofSpecOf = (file = PROOF_FILE) => ({
  file,
  entry: '一条能重跑的命令',
  steps: [{
    run: '另一条能重跑的命令',
    outcomes: ['这条命令证明的契约要求 id'],
  }],
  note: '平台在干净副本里跑；证明和辅助脚本只能读交付仓库里的文件，原图等输入先复制进仓库。',
})
const PROOF_VERSION = 1
// 命令可以是一条长管道或 node -e；截断命令等于把它改成另一条坏命令，
// 所以超长时宁可当“没有证明”，也不执行半条。
export const PROOF_ENTRY_LIMIT = 2_000

const command = value => {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  return trimmed === '' || trimmed.length > PROOF_ENTRY_LIMIT ? '' : trimmed
}

// steps 写成字符串或 { run, outcomes } 都行；归一化后一律是 { run, outcomes }。
// outcomes 是这条 step 证明的契约要求，平台据此把结果映射到验收。
const stepsOf = value => (Array.isArray(value) ? value : [])
  .map(item => {
    const run = command(typeof item === 'string' ? item : item?.run)
    if (run === '') return null
    const outcomes = (Array.isArray(item?.outcomes) ? item.outcomes : [])
      .map(outcome => (typeof outcome === 'string' ? outcome.trim().slice(0, 40) : ''))
      .filter(Boolean)
    return { run, outcomes: [...new Set(outcomes)] }
  })
  .filter(Boolean)
  .slice(0, 8)

export const normalizeProof = value => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const entry = command(value.entry)
  if (entry === '') return null
  return { version: PROOF_VERSION, entry, steps: stepsOf(value.steps) }
}
