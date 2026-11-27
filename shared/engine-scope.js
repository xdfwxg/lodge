// 驱动在 /api/instances 的 capabilities 里自己报“能把角色面表达多细”：
//   exact  —— 能按工具收窄；coarse —— 只有沙箱档位，分不开“执行”和“写”；off —— 没有工具面。
// Lodge 不认识具体引擎，只读这份握手；没报就按 unknown 处理，需要手时拒绝。
const SCOPES = new Set(['exact', 'coarse', 'off'])

export const scopeOf = instance => {
  const scope = instance?.capabilities?.scope
  return typeof scope === 'string' && SCOPES.has(scope) ? scope : 'unknown'
}

// 角色要什么，引擎能不能表达；不能表达就返回一句能直接显示的原因。
export const scopeRefusal = ({ instance, permissions = {} }) => {
  const scope = scopeOf(instance)
  const engine = instance?.instanceId ?? instance?.engine ?? instance?.driverKind ?? ''
  const exec = permissions.exec === true
  const write = permissions.write === true
  if (scope === 'exact') return ''
  if (scope === 'off') return exec || write ? '还不能改文件、跑命令' : ''
  if (scope === 'coarse') {
    // codex 的 shell 就是写：要求“能执行、不能写”的角色它表达不了。
    return exec && !write ? `${engine} 分不开“执行”和“写”，这一步要求只读副本` : ''
  }
  return `${engine === '' ? '这个引擎' : engine} 没有声明工具面，不能确认它按角色收窄`
}
