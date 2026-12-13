const plannerDecision = value => {
  const raw = String(value ?? '').trim().toLowerCase()
  if (raw === 'rework' || raw === '返工' || raw === '重做') return 'rework'
  if (raw === 'human' || raw === 'handoff' || raw === '交给人' || raw === '人工' || raw === '转人工') return 'human'
  return null
}

// 规划师对验收退回的决定：返工或交给人。
export const submitDecision = ({ args, reason }) => {
  const decision = plannerDecision(args.decision)
  if (decision === null) return { ok: false, text: 'decision 只能是 rework 或 human。' }
  const options = Array.isArray(args.options)
    ? args.options.slice(0, 3).filter(item => (
      item !== null &&
      typeof item === 'object' &&
      typeof item.title === 'string' &&
      item.title.trim() !== '' &&
      (item.action === 'accept' || item.action === 'rework')
    ))
    : []
  return {
    ok: true,
    text: `已收到规划决定：${decision}`,
    structured: {
      ok: true,
      decision,
      reason,
      actionRequired: typeof args.actionRequired === 'string' ? args.actionRequired : '',
      ...(options.length === 0 ? {} : { options }),
    },
  }
}
