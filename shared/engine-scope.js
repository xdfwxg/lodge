// 驱动必须声明它能把角色面表达得多细；表达不了就拒绝，不悄悄忽略。
// `exact`：能按工具收窄；`coarse`：只有沙箱档位，分不开“执行”和“写”；`off`：没有工具面。
const SCOPE_SUPPORT = Object.freeze({
  pi: 'exact',
  // 契约测试里的假引擎：行为和 pi 一样，能按工具收窄。
  fake: 'exact',
  claude: 'off',
  codex: 'coarse',
})

export const scopeOf = engineId => SCOPE_SUPPORT[String(engineId ?? '')] ?? 'unknown'

// 角色要什么，引擎能不能表达；不能表达就返回一句能直接显示的原因。
export const scopeRefusal = ({ engine, permissions = {} }) => {
  const scope = scopeOf(engine)
  const exec = permissions.exec === true
  const write = permissions.write === true
  if (scope === 'exact') return ''
  if (scope === 'off') return exec || write ? '还不能改文件、跑命令' : ''
  if (scope === 'coarse') {
    // codex 的 shell 就是写：要求“能执行、不能写”的角色它表达不了。
    return exec && !write ? `${engine} 分不开“执行”和“写”，这一步要求只读副本` : ''
  }
  return `${engine} 没有声明工具面，不能确认它按角色收窄`
}

