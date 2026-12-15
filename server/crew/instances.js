import { availableEngines, resolveEngine } from '../../shared/engine-readiness.js'

// “这台引擎现在能不能用”只在需要判断的时候问一次。
// 列表本身只读基座的记录；检查会执行用户机器上的命令，所以只能由真实需要触发
// （建房、换身体、用户点检查），不能拿渲染列表去触发。

export const instancesAtNeed = async (engine, { kinds = [] } = {}) => {
  const read = async () => {
    if (typeof engine?.instances !== 'function') return []
    try {
      return await engine.instances()
    } catch {
      return []
    }
  }
  const list = await read()
  const wanted = kinds.length === 0
    ? list
    : list.filter(item => kinds.includes(item?.id) || kinds.includes(item?.engine))
  const unknown = wanted.filter(item => item?.state === 'unknown')
  let resolved = list
  if (unknown.length > 0 && typeof engine?.probe === 'function') {
    const probed = await engine.probe([...new Set(unknown.map(item => item.id))])
    // 检查失败时保留原列表：宁可显示“还没检查过”，也不假装可用。
    if (Array.isArray(probed) && probed.length > 0) resolved = probed
  }
  return resolved
}

// 第一次真的要用一台还没接的引擎：先登记，再按登记后的事实重判。
// 加成员和换身体都走这一条；登记失败时把“这台机器上能用什么”一起交回去。
export const ensureInstanceReady = async ({ engine, instances, instance } = {}) => {
  let list = Array.isArray(instances) ? instances : []
  let chosen = instance
  const unregistered = chosen !== undefined && (chosen.state === 'unsupported' || chosen.state === 'unknown')
  if (!unregistered || typeof engine?.ensureEngine !== 'function') {
    return { instances: list, instance: chosen, error: null }
  }
  const ensured = await engine.ensureEngine(chosen.id)
  if (ensured.error !== undefined) {
    return { instances: list, instance: chosen, error: `${ensured.error}；这台机器上能用的是 ${availableEngines(list)}` }
  }
  list = await engine.instances()
  chosen = resolveEngine(list, ensured.instance.id)
  return { instances: list, instance: chosen, error: null }
}
