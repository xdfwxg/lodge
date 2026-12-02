// 保险丝断掉时的房间文案：基座只交事实（哪种上限、量到多少、谁占得最多），
// 句子只在这里写一次。未知的 kind 不编话，交给调用方的兜底。
const sizeText = bytes => {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value <= 0) return ''
  const mb = Math.floor(value / (1024 * 1024))
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`
}

const groupsText = groups => (Array.isArray(groups) ? groups : [])
  .filter(group => typeof group?.name === 'string' && group.name !== '' && Number.isFinite(Number(group.bytes)) && Number(group.bytes) > 0)
  .slice(0, 3)
  .map(group => {
    const count = Number(group.count)
    const size = sizeText(group.bytes)
    return Number.isInteger(count) && count > 1 ? `${group.name} ×${count} ${size}` : `${group.name} ${size}`
  })
  .join('、')

export const limitCopyOf = limit => {
  if (limit === null || typeof limit !== 'object') return ''
  if (limit.kind === 'memory') {
    const parts = [`这一回合的进程树超过内存上限（${Number(limit.limitMb) || 0} MB）；已整组停掉。`]
    const measured = sizeText(limit.measuredBytes)
    if (measured !== '') parts.push(`量到 ${measured}。`)
    if (Number.isInteger(Number(limit.processes)) && Number(limit.processes) > 0) parts.push(`共 ${Number(limit.processes)} 个进程。`)
    const groups = groupsText(limit.groups)
    if (groups !== '') parts.push(`占得最多：${groups}。`)
    return parts.join('')
  }
  if (limit.kind === 'processes') {
    return `这一回合的进程数超过上限（${Number(limit.limit) || 0}）；已整组停掉。`
  }
  if (limit.kind === 'disk') {
    return `这一回合写到磁盘的量超过上限（${Number(limit.limitMb) || 0} MB），或磁盘余量低于下限；已整组停掉。`
  }
  return ''
}
