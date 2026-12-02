// 引擎自己的控制面：它启动、续跑时一定要连的自家服务（codex 的 chatgpt.com）。
// 这不是干活要去的网站；房间等级决定放不放它进来，放就写在边界卡上。
import { networkModeOf } from './room-policy.js'

const list = value => (Array.isArray(value) ? value : [])
const clean = value => (typeof value === 'string' ? value.trim().toLowerCase().replace(/\.$/, '') : '')

export const controlHostsOf = engine => [...new Set(
  list(engine?.capabilities?.controlHosts).map(clean).filter(host => host !== ''),
)]

// 一位成员能不能用这台引擎：验收员只连模型；其余位置按房间等级放行引擎自己的控制面。
// 返回空字符串表示能用；否则是一句能直接给用户看的原因。
export const engineFitReason = (engine, policy, { role = '' } = {}) => {
  if (engine === null || engine === undefined) return '这台引擎现在不可用'
  const name = String(engine.name ?? engine.id ?? '').trim() || '这台引擎'
  // 没声明控制面是 unknown，不是“没有”：边界上不能当成放行。
  if (engine?.capabilities?.controlHostsDeclared === false) {
    if (role === 'verifier') return `验收员只连模型，${name} 没有声明自己的控制面，不能确认它起得来`
    if (networkModeOf(policy) === 'model') return `这间房只连模型，${name} 没有声明自己的控制面，不能确认它起得来`
    return ''
  }
  const hosts = controlHostsOf(engine)
  if (hosts.length === 0) return ''
  if (role === 'verifier') {
    return `验收员只连模型，${name} 启动要连自己的服务（${hosts.join('、')}）`
  }
  if (networkModeOf(policy) === 'model') {
    return `这间房只连模型，${name} 启动要连自己的服务（${hosts.join('、')}）`
  }
  return ''
}

export const engineFitsRoom = (engine, policy, options = {}) => engineFitReason(engine, policy, options) === ''
