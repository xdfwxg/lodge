import { createElement as h, useEffect, useMemo, useState } from 'react'

// 读游标是用户自己的，不是房间事实：只存在本机，不写回房间，也不影响任何判定。
// items 里事件和消息的 seq 是两套自增序列，不能横向比较；`at` 是同一把服务端时钟，用它做读标记。
export const lastSeenKeyOf = (roomId, goalId) => `lodge.lastSeen.${roomId}.${goalId}`

export const readCursor = (storage, key) => {
  try {
    const raw = storage?.getItem(key)
    if (raw === null || raw === undefined || raw === '') return null
    const value = Number(raw)
    return Number.isFinite(value) && value > 0 ? value : null
  } catch {
    return null
  }
}

export const writeCursor = (storage, key, at) => {
  if (!Number.isFinite(at) || at <= 0) return
  try {
    storage?.setItem(key, String(at))
  } catch {
    // 隐私模式或禁用存储时只是没有“上次之后”这一句，不影响房间。
  }
}

const localStore = () => {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

export const maxAtOf = items => (
  (Array.isArray(items) ? items : [])
    .map(item => (Number.isFinite(item?.at) ? item.at : 0))
    .reduce((latest, at) => Math.max(latest, at), 0)
)

export const lastSeenSummaryOf = ({ items = [], cursor = null } = {}) => {
  if (!Number.isFinite(cursor)) return ''
  const doneStages = new Set()
  let waiting = 0
  for (const item of Array.isArray(items) ? items : []) {
    if (!Number.isFinite(item?.at) || item.at <= cursor) continue
    if (item.kind === 'review' && item.passed === true && Number.isInteger(item.stageIndex)) {
      doneStages.add(item.stageIndex)
    }
    if (
      (item.kind === 'decision' && item.status === 'running') ||
      (item.kind === 'block' && item.status === 'blocked')
    ) {
      waiting += 1
    }
  }
  const parts = []
  if (doneStages.size > 0) parts.push(`${doneStages.size} 步完成`)
  if (waiting > 0) parts.push(`${waiting} 件事等你`)
  return parts.length === 0 ? '' : `上次之后：${parts.join(' · ')}`
}

export function LastSeenLine({ room }) {
  const goalId = room?.goalState?.id ?? room?.workRound?.goalId ?? room?.workRound?.id ?? room?.id ?? ''
  const key = lastSeenKeyOf(room?.id ?? '', goalId)
  const items = Array.isArray(room?.items) ? room.items : []
  const maxAt = maxAtOf(items)
  // 基线只在挂载时读一次：房间详情会异步补全，摘要跟着 items 重新算，但“上次”不跟着漂。
  const [cursor] = useState(() => {
    const storage = localStore()
    return storage === null ? null : readCursor(storage, key)
  })
  const summary = useMemo(() => lastSeenSummaryOf({ items, cursor }), [items, cursor])
  useEffect(() => {
    const storage = localStore()
    if (storage === null) return
    writeCursor(storage, key, maxAt)
  }, [key, maxAt])
  return summary === '' ? null : h('p', { className: 'studio-last-seen' }, summary)
}
