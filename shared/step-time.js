// 一步花了多久、花在谁身上：收盘复盘里的一句话，用事实说话，不做仪表盘。
// 只报两种数字——这一步的总时间，以及占比最大的那一位花了多久；快的一步不说（安静是默认）。
export const SLOW_STEP_MS = 120_000
// 只有一位真的占了大头才点名；一半一半点名等于把事实说成判断。
const DOMINANT_SHARE = 0.6

const ROLE_LABEL = Object.freeze({
  planner: '规划',
  executor: '执行',
  verifier: '验收',
})

// 2 分 14 秒 / 48 秒 / 1 小时 3 分
export const clockTextOf = ms => {
  const seconds = Math.max(0, Math.round(Number(ms) / 1000))
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) {
    const rest = seconds % 60
    return rest === 0 ? `${minutes} 分` : `${minutes} 分 ${rest} 秒`
  }
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${hours} 小时` : `${hours} 小时 ${rest} 分`
}

// 每步的记录按成员归拢：谁的活占了这一步的大头。
const partsOf = times => {
  const by = new Map()
  for (const item of Array.isArray(times) ? times : []) {
    if (!Number.isFinite(item?.ms) || item.ms <= 0) continue
    const key = ROLE_LABEL[item.roleKind] === undefined ? String(item.roleKind ?? '') : item.roleKind
    by.set(key, (by.get(key) ?? 0) + item.ms)
  }
  return [...by.entries()]
    .map(([roleKind, ms]) => ({ roleKind, ms }))
    .sort((a, b) => b.ms - a.ms)
}

// 最慢的那一步；没有超过阈值的就返回 null（快的一步不解释自己）。
export const slowestStepOf = ({ stages = [], times = [] } = {}) => {
  let best = null
  ;(Array.isArray(stages) ? stages : []).forEach((stage, index) => {
    const own = (Array.isArray(times) ? times : []).filter(item => item?.stage === index)
    const totalMs = own.reduce((sum, item) => sum + (Number.isFinite(item?.ms) ? item.ms : 0), 0)
    if (totalMs <= 0) return
    if (best === null || totalMs > best.totalMs) best = { index, title: stage?.title ?? '', totalMs, parts: partsOf(own) }
  })
  if (best === null || best.totalMs < SLOW_STEP_MS) return null
  const top = best.parts[0]
  const dominant = top !== undefined && top.ms / best.totalMs >= DOMINANT_SHARE ? top : null
  return { ...best, dominant }
}

// 复盘里的一句话：`第 2 步 2 分 14 秒，其中验收 1 分 35 秒`。
export const slowStepTextOf = ({ stages = [], times = [] } = {}) => {
  const slow = slowestStepOf({ stages, times })
  if (slow === null) return ''
  const where = `第 ${slow.index + 1} 步`
  const total = clockTextOf(slow.totalMs)
  if (slow.dominant === null) return `${where}用了 ${total}`
  const label = ROLE_LABEL[slow.dominant.roleKind]
  if (label === undefined) return `${where}用了 ${total}`
  return `${where}用了 ${total}，其中${label} ${clockTextOf(slow.dominant.ms)}`
}
