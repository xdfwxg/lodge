// 证明是交回里唯一可执行的东西：entry 与 steps 随 submit_work 提交、在交付副本里跑。
// 平台只认它，角色不再提交自由命令；读 VCS 状态的命令在这里就拒绝——改动绑定是平台自己的证明。
// 带前置参数也算：`git -C repo status`、`git -c core.pager=cat diff`、`git --git-dir=.git status`；
// 包在 shell 引号里也算：`bash -c 'git status'` 不能因为前面多了一个引号就漏掉。
const VCS_STATE = /(^|[\s;&|('"`])git\s+(?:(?:-C\s+\S+\s+)|(?:-c\s+\S+\s+)|(?:--?[A-Za-z0-9][A-Za-z0-9-]*(?:=\S+)?\s+))*(status|diff|log|ls-files|show-ref|rev-parse)\b/
// 成员私有目录（.lodge/）不随交付走，干净副本里没有；辅助文件要放进仓库。
const PRIVATE_SUPPORT = /(^|[\s"'=])(?:\.lodge[\\/]|\/\.lodge\/)/i

export const vcsStateCommandOf = command => {
  const text = typeof command === 'string' ? command.trim() : ''
  return text !== '' && VCS_STATE.test(text) ? text.slice(0, 200) : ''
}

export const proofManifestProblem = proof => {
  if (proof === null || typeof proof !== 'object') return '证明文件格式不对'
  const commands = [
    proof.entry,
    ...(Array.isArray(proof.steps)
      ? proof.steps.map(step => (typeof step === 'string' ? step : step?.run))
      : []),
  ]
  for (const command of commands) {
    const state = vcsStateCommandOf(command)
    if (state !== '') return `证明里这条命令在看工作区状态（${state}）；改动绑定由平台自己算，检查只看内容和行为`
    if (PRIVATE_SUPPORT.test(String(command ?? ''))) {
      return '证明引用了成员私有目录（.lodge/）；辅助文件要随交付走（例如 tools/），不能放在不随交付走的目录里'
    }
  }
  return ''
}
