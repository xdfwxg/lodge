import { createElement as h, useState } from 'react'

// 合同是界面房间唯一必须先由人做的决定：看一遍要求、边界，再按开始。
// 批准之后这张卡就消失，房间回到“在跑”的一种状态。
export function ContractCard({ room = null, onApprove = null }) {
  const round = room?.workRound ?? {}
  const contract = round.plan?.contract ?? null
  const pending = round.contractApproval === 'pending'
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!pending || contract === null) return null
  const outcomes = Array.isArray(contract.outcomes) ? contract.outcomes : []
  const boundaries = Array.isArray(contract.boundaries) ? contract.boundaries : []
  const approve = async () => {
    if (busy || typeof onApprove !== 'function') return
    setBusy(true)
    setError('')
    const result = await onApprove(contract.revision)
    if (result?.ok === false) setError(result.error ?? '没能开始；再试一次')
    setBusy(false)
  }
  return h('section', {
    className: 'studio-contract-card',
    'aria-label': '合同',
    // 岛的「去处理」按这个标记滚到要拍的卡；合同卡也是人的一个决定。
    'data-room-decision': 'contract',
  },
    h('div', { className: 'studio-contract-head' },
      h('b', null, '这一轮怎么做'),
      h('span', null, `合同 v${contract.revision ?? 1}`)),
    h('ul', { className: 'studio-contract-clauses' },
      ...outcomes.map(outcome => h('li', { key: outcome.id, className: 'studio-contract-clause' },
        h('span', { className: 'studio-contract-id' }, outcome.id),
        h('span', { className: 'studio-contract-statement' }, outcome.statement),
        typeof outcome.observable === 'string' && outcome.observable.trim() !== ''
          ? h('span', { className: 'studio-contract-observable' }, `看到：${outcome.observable}`)
          : null))),
    boundaries.length === 0
      ? null
      : h('p', { className: 'crew-field-hint' }, `边界：${boundaries.join('、')}`),
    error === '' ? null : h('p', { className: 'crew-field-hint', role: 'alert' }, error),
    h('div', { className: 'studio-contract-actions' },
      h('button', {
        type: 'button',
        className: 'crew-accept',
        disabled: busy,
        onClick: () => void approve(),
      }, busy ? '正在开始…' : '开始')))
}
