// 首次启动、升级或换后端后跑一次能力基准：什么时候该跑，只由基座交回的同一份事实决定。
// 没有报告、报告来自别的后端（基座会给 null）、探针套件版本变了、应用升级过，都要重跑；
// 刚跑过没成功，先等一会儿再试，不在启动时刷屏。
export const CAPABILITY_RETRY_MS = 12 * 60 * 60 * 1000
export const CAPABILITY_RUNNING_MS = 30 * 60 * 1000

export const capabilityCheckDue = ({
  health = null,
  last = null,
  now = Date.now(),
  appVersion = null,
  specVersion = null,
} = {}) => {
  if (health === null || typeof health !== 'object') return false
  if (health.box !== 'on') return false
  // 基座说过：报告必须来自当前后端，否则 health 里就是 null。这里只信这一个判断。
  const current = health.sandbox_capabilities
  if (current !== null && typeof current === 'object') {
    const known = value => value !== null && value !== undefined && value !== ''
    const suiteFresh = !known(specVersion) || current.version === specVersion
    const appFresh = !known(appVersion) || (last !== null && last?.appVersion === appVersion)
    if (suiteFresh && appFresh) return false
  }
  const state = typeof last?.state === 'string' ? last.state : ''
  const at = Number.isFinite(last?.at) ? last.at : 0
  if (state === 'running' && now - at < CAPABILITY_RUNNING_MS) return false
  if (state === 'failed' && now - at < CAPABILITY_RETRY_MS) return false
  return true
}
