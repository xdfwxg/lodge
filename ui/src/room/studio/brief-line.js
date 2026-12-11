import { createElement as h } from 'react'
import { studioBriefOf } from './brief.js'

const proofOf = counts => {
  if (counts === null || counts === undefined || !(counts.total > 0)) return ''
  return [
    `已验 ${counts.verified ?? 0}/${counts.total}`,
    counts.waived > 0 ? `${counts.waived} 条你已放行` : '',
    counts.rejected > 0 ? `${counts.rejected} 条没过` : '',
    counts.highRisk > 0 ? `${counts.highRisk} 条高风险` : '',
  ].filter(Boolean).join(' · ')
}

// 逐条的“现在归谁”：说人话，不露 route/depth 这些内部词。
const stateCopyOf = item => {
  if (item.state === 'waived') return '已放行（你）'
  if (item.state === 'rejected') {
    return item.route === 'executor' ? '没过 · 等执行官改' : item.route === 'human' ? '没过 · 等你定' : '没过 · 等规划师改'
  }
  if (item.state === 'open') {
    return item.depth === 'human' ? '待判 · 等你看' : item.depth === 'machine' ? '待判 · 等检查' : '待判 · 等验收员'
  }
  return item.by === '' ? '已验' : `已验（${item.by}）`
}

const ledgerOf = brief => {
  const obligations = Array.isArray(brief?.obligations) ? brief.obligations : []
  const counts = brief?.counts
  if (obligations.length === 0 || counts === null || counts === undefined) return null
  const open = (counts.open ?? 0) + (counts.rejected ?? 0) + (counts.waived ?? 0)
  // 全部验完、又没有高风险时不再铺明细：交付卡已经能看逐条结果。
  if (open === 0 && !(counts.highRisk > 0)) return null
  const summary = [
    `逐条：已验 ${counts.verified ?? 0}/${counts.total ?? obligations.length}`,
    counts.waived > 0 ? `${counts.waived} 条你已放行` : '',
    counts.rejected > 0 ? `${counts.rejected} 条没过` : '',
    counts.open > 0 ? `${counts.open} 条待判` : '',
  ].filter(Boolean).join(' · ')
  const ordered = [
    ...obligations.filter(item => item.state !== 'verified'),
    ...obligations.filter(item => item.state === 'verified'),
  ]
  return h('details', { className: 'studio-ledger' },
    h('summary', { className: 'studio-ledger-summary' }, summary),
    h('ul', { className: 'studio-ledger-list' },
      ordered.map(item => h('li', {
        key: item.key,
        className: `studio-ledger-row${item.risk === 'high' ? ' studio-ledger-risk' : ''}`,
        'data-state': item.state,
      },
      h('span', { className: 'studio-ledger-label' }, item.label),
      h('span', { className: 'studio-ledger-state' }, stateCopyOf(item)),
      item.risk === 'high' ? h('span', { className: 'studio-ledger-high' }, '高风险') : null))))
}

// 岛上讲目标与步骤，这一行只补“谁、在等谁、验到哪、谁验的”。
// 需要人拍板时只出现一个“去处理”，真正的动作留在卡上。
export const StudioBriefLine = ({ room = null, onDecision = null }) => {
  const brief = studioBriefOf(room)
  if (brief === null) return null
  const stateLine = [brief.step, brief.doing === '' ? (brief.waiting === '' ? '' : `在等${brief.waiting}`) : brief.doing]
    .filter(Boolean)
    .join(' · ')
  const proof = proofOf(brief.counts)
  const lastLine = brief.lastVerified === ''
    ? ''
    : `最新：${brief.lastVerified}${brief.verifiedBy === '' ? '' : `（${brief.verifiedBy}验的）`}`
  const ledger = ledgerOf(brief)
  return h('div', { className: 'studio-brief', 'data-room-brief': true },
    stateLine === '' ? null : h('div', { className: 'studio-brief-state' }, stateLine),
    proof === '' && lastLine === '' ? null : h('div', { className: 'studio-brief-proof' },
      proof === '' ? null : h('span', null, proof),
      proof !== '' && lastLine !== '' ? h('span', { className: 'studio-brief-dot', 'aria-hidden': 'true' }, ' · ') : null,
      lastLine === '' ? null : h('span', { className: 'studio-brief-last' }, lastLine)),
    ledger,
    brief.decision === ''
      ? null
      : h('button', {
        type: 'button',
        className: 'studio-brief-decide',
        onClick: () => onDecision?.(),
      }, '去处理', h('span', { className: 'studio-brief-decide-title' }, brief.decision)))
}
