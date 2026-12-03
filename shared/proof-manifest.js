// 证明是交回里唯一可执行的东西：entry 与 steps 随 submit_work 提交、在交付副本里跑。
// 平台只认它，角色不再提交自由命令；读 VCS 状态的命令在这里就拒绝——改动绑定是平台自己的证明。
// 带前置参数也算：`git -C repo status`、`git --no-pager diff`。
const VCS_STATE = /(^|[\s;&|(])git\s+(?:-C\s+\S+\s+)?(?:--?[A-Za-z0-9][A-Za-z0-9-]*\s+)*(status|diff|log|ls-files|show-ref|rev-parse)\b/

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
  }
  return ''
}
