// 评测里的成本只报引擎真的报过的数：未知就是未知，不把 0 当成“免费”。
// reported 才是可加的总数；partial 只是下限；unknown 不进平均值。
export const costOfUsage = usage => {
  const status = typeof usage?.costStatus === 'string'
    ? usage.costStatus
    : (Number.isFinite(usage?.costMicroUsd) ? 'reported' : 'unknown')
  const micro = Number(usage?.costMicroUsd)
  const reported = status === 'reported' && Number.isFinite(micro)
  const partial = status === 'partial' && Number.isFinite(micro)
  return {
    costStatus: reported ? 'reported' : partial ? 'partial' : 'unknown',
    costUsd: reported ? micro / 1_000_000 : null,
    costLowerBoundUsd: partial ? micro / 1_000_000 : null,
  }
}

export const costSummaryOf = rows => {
  const list = Array.isArray(rows) ? rows : []
  const reported = list.filter(row => row?.costStatus === 'reported' && Number.isFinite(row?.costUsd))
  const partial = list.filter(row => row?.costStatus === 'partial' && Number.isFinite(row?.costLowerBoundUsd))
  const total = reported.reduce((sum, row) => sum + row.costUsd, 0)
  const lowerBoundTotal = partial.reduce((sum, row) => sum + row.costLowerBoundUsd, 0)
  return {
    reportedRuns: reported.length,
    partialRuns: partial.length,
    unknownRuns: list.length - reported.length - partial.length,
    total,
    mean: reported.length === 0 ? null : total / reported.length,
    lowerBoundTotal,
  }
}

export const costTextOf = summary => {
  if (summary.reportedRuns === 0 && summary.partialRuns === 0) {
    return `未报（${summary.unknownRuns} 次运行都没有用量）`
  }
  const exact = summary.reportedRuns === 0
    ? '没有完整费用'
    : `平均 $${summary.mean.toFixed(4)} · 合计 $${summary.total.toFixed(4)}`
  const partial = summary.partialRuns === 0
    ? ''
    : ` · 只报下限 ${summary.partialRuns} 次（至少 $${summary.lowerBoundTotal.toFixed(4)}）`
  return `${exact} · 未报 ${summary.unknownRuns} 次${partial}`
}

export const costCellOf = row => {
  if (row?.costStatus === 'reported' && Number.isFinite(row?.costUsd)) return `$${row.costUsd.toFixed(4)}`
  if (row?.costStatus === 'partial' && Number.isFinite(row?.costLowerBoundUsd)) return `≥$${row.costLowerBoundUsd.toFixed(4)}`
  return '—'
}
