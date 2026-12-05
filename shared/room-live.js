// 岛的实时状态只从 items 读：在做什么、谁在做、下一步、一个动作。
// 优先等人处理的事；其余取链上最后一件事，不另算一套状态。
const PRIORITY = Object.freeze({
  decision: 0,
  block: 1,
  review: 2,
  work: 3,
  plan: 4,
  result: 5,
})

const ACTION = Object.freeze({
  decision: 'open-decision',
  block: 'view-progress',
  review: 'view-result',
  work: 'view-progress',
  plan: 'view-progress',
  result: 'view-result',
})

const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim()

const textOf = item => {
  const who = clean(item.actorName)
  const summary = clean(item.summary)
  if (item.kind === 'decision') return summary || '有一件事等你决定'
  if (item.kind === 'block') return summary || '有一步被挡住了'
  if (item.kind === 'review') return summary ? `${who} 验收：${summary}` : `${who} 已验收`
  if (item.kind === 'work') return summary ? `${who} 在做：${summary}` : `${who} 在做这一步`
  if (item.kind === 'plan') return summary ? `规划师在排期：${summary}` : '规划师在排期'
  if (item.kind === 'result') return summary ? `已交付：${summary}` : '已交付'
  return summary
}

// 未处理的 decision / block 永远优先；其余看链上最后一件事。
export const liveOf = (items = []) => {
  const roomItems = (Array.isArray(items) ? items : []).filter(item => (
    item !== null && typeof item === 'object' && PRIORITY[item.kind] !== undefined
  ))
  if (roomItems.length === 0) return null
  const open = roomItems
    .filter(item => (item.kind === 'decision' || item.kind === 'block')
      && item.status !== 'done' && item.status !== 'cancelled')
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0))[0]
  const latest = [...roomItems].sort((a, b) => (
    (a.at ?? 0) - (b.at ?? 0) || (a.seq ?? 0) - (b.seq ?? 0)
  )).at(-1)
  const item = open ?? latest
  return {
    mode: item.kind,
    text: textOf(item),
    actor: item.actor ?? null,
    actorName: item.actorName ?? null,
    action: ACTION[item.kind] ?? null,
    stepId: item.stepId ?? null,
    stepTitle: item.stepTitle ?? null,
    at: item.at ?? null,
    itemId: item.id ?? null,
  }
}
