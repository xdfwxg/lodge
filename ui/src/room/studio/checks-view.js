import { createElement as h } from 'react'

// 一条检查在结果卡上只有四种样子：通过、没通过、没算数、没跑成。
// “没算数”就是平台跑过、但改动前也绿或实现退回后仍绿——它证明不了这次交付。
export const checkOutcomeOf = check => {
  if (check?.status === 'failed') return { key: 'failed', label: '没通过' }
  if (check?.status === 'passed' && check?.vacuous === true) {
    return { key: 'skipped', label: '不算检查', note: '改动前也绿' }
  }
  if (check?.status === 'passed' && check?.mutation === 'survived') {
    return { key: 'skipped', label: '不算检查', note: '实现退回后仍绿' }
  }
  if (check?.status === 'passed') return { key: 'passed', label: '通过' }
  if (check?.status === 'timeout') return { key: 'unrun', label: '没跑成', note: '超时' }
  return { key: 'unrun', label: '没跑成' }
}

// 多位验收员看到的是同一轮检查：按“要求 + 命令”去重，不把同一件事说两遍。
export const uniqueChecksOf = verdicts => {
  const seen = new Set()
  const checks = []
  for (const verdict of Array.isArray(verdicts) ? verdicts : []) {
    for (const check of Array.isArray(verdict?.checks) ? verdict.checks : []) {
      const key = `${check?.id ?? ''}\u0000${check?.command ?? ''}`
      if (seen.has(key)) continue
      seen.add(key)
      checks.push(check)
    }
  }
  return checks
}

const SUMMARY = [
  ['passed', '条通过'],
  ['failed', '条没通过'],
  ['skipped', '条没算数'],
  ['unrun', '条没跑成'],
]

export function ChecksLine({ checks = [] }) {
  if (!Array.isArray(checks) || checks.length === 0) return null
  const outcomes = checks.map(checkOutcomeOf)
  const summary = SUMMARY
    .map(([key, label]) => {
      const count = outcomes.filter(outcome => outcome.key === key).length
      return count === 0 ? '' : `${count} ${label}`
    })
    .filter(Boolean)
    .join(' · ')
  return h('div', { className: 'crew-verdict-checks' },
    h('span', { className: 'crew-verdict-checks-summary' }, `检查 ${summary}`),
    h('details', { className: 'crew-verdict-checks-detail' },
      h('summary', null, '明细'),
      h('ul', null, checks.map((check, index) => {
        const outcome = outcomes[index]
        const text = typeof check.statement === 'string' && check.statement !== ''
          ? check.statement
          : (check.command ?? check.id ?? '')
        return h('li', {
          key: check.id ?? index,
          className: 'crew-verdict-check',
          'data-tone': outcome.key,
          title: check.command ?? text,
        },
        h('span', { className: 'crew-verdict-check-dot', 'aria-hidden': 'true' }),
        h('span', { className: 'crew-verdict-check-text' }, text),
        h('span', { className: 'crew-verdict-check-label' },
          outcome.note === undefined ? outcome.label : `${outcome.label}（${outcome.note}）`))
      }))))
}
