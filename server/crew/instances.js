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
  if (unknown.length === 0 || typeof engine?.probe !== 'function') return list
  const probed = await engine.probe([...new Set(unknown.map(item => item.id))])
  // 检查失败时保留原列表：宁可显示“还没检查过”，也不假装可用。
  return Array.isArray(probed) && probed.length > 0 ? probed : list
}
