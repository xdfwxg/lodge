// 执行官在回合里当场申请扩包：工具只收形状，放不放行由平台看“是不是别人的包”再定。
// 解析和归一化放在一处：看门人（boundary-watch）和交回时的边界读同一份放行。
import { isAbsolute, relative } from 'node:path'

// 工具名可能带 MCP 前缀（mcp__lodge_gate__request_scope / lodge_gate_request_scope）。
export const isScopeTool = name => /(^|[:_.])request_scope$/.test(String(name ?? ''))

const inputOf = raw => {
  if (raw === null || typeof raw !== 'object') {
    if (typeof raw !== 'string') return null
    try {
      return JSON.parse(raw)
    } catch {
      // 活动预览可能被截断；申请只有两个字段，从残片里也认得出来。
      const match = raw.match(/"path"\s*:\s*"([^"]+)"/)
      return match === null ? null : { path: match[1] }
    }
  }
  return raw
}

export const scopeRequestOf = message => {
  // 被工具拒掉的调用不算申请：ok 明确为 false 时才排除。
  if (message?.kind !== 'activity' || message.ok === false) return null
  if (!isScopeTool(message.tool?.name)) return null
  const input = inputOf(message.tool?.input)
  const path = typeof input?.path === 'string' ? input.path.trim() : ''
  if (path === '') return null
  const why = typeof input?.why === 'string' ? input.why.trim().slice(0, 200) : ''
  return { path, why }
}

// 申请只能落在工作副本里的相对路径：绝对路径必须在这个副本内，`..` 一律不收。
export const scopePathOf = (path, root) => {
  let value = String(path ?? '').trim().replace(/\\/g, '/')
  if (value === '') return null
  if (isAbsolute(value)) {
    if (typeof root !== 'string' || root === '' || !value.startsWith(root)) return null
    value = relative(root, value).replace(/\\/g, '/')
  }
  value = value.replace(/^\.\//, '')
  if (value === '' || isAbsolute(value)) return null
  // 任何一段是 `..` 都算跳出副本，不靠开头几个字符判断。
  if (value.split('/').some(segment => segment === '..')) return null
  return value
}

// 别人的包认领的路径（目录按前缀）永远不批：写它就是在写别人的交付物。
export const claimedByOther = (path, reserved) => (Array.isArray(reserved) ? reserved : [])
  .some(item => path === item || path.startsWith(`${String(item).replace(/\/+$/, '')}/`))
