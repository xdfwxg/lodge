import { createElement as h } from 'react'
import { useOverlay } from '../overlay.js'
import { dateTimeOf } from '../view-format.js'

// 本机证明：这台机器的保护逐条是什么状态。只读基座交回的同一份能力报告，
// 三态词和边界卡一致；没有报告就如实说没检查过，不补、不猜。
const STATE_WORD = Object.freeze({ granted: '有', degraded: '有折扣', unsupported: '做不到' })
const STATES = new Set(Object.keys(STATE_WORD))

// 报告形状：{ at, profiles: { standard: …, strict: … } }
// 读基座报的这台平台的默认档位（macOS 严格档，Windows 标准档），不把平台差异推给用户。
export const sandboxCheckOf = runtime => {
  const report = runtime?.capabilities !== null && typeof runtime?.capabilities === 'object'
    ? runtime.capabilities
    : null
  const profileName = runtime?.sandboxProfile === 'standard' ? 'standard' : 'strict'
  const profile = report?.profiles?.[profileName]
  const capabilities = profile?.capabilities !== null && typeof profile?.capabilities === 'object'
    ? profile.capabilities
    : null
  const rows = capabilities === null
    ? []
    : Object.entries(capabilities).map(([id, value]) => ({
      id,
      label: typeof value?.label === 'string' && value.label !== '' ? value.label : id,
      state: STATES.has(value?.state) ? value.state : 'unsupported',
    }))
  return {
    checked: report !== null && capabilities !== null,
    rows,
    at: Number.isFinite(report?.at) ? report.at : null,
  }
}

const summaryOf = check => {
  if (!check.checked) return '这台机器的保护还没检查过。'
  const bad = check.rows.filter(row => row.state !== 'granted').length
  return bad === 0 ? `${check.rows.length} 项保护都有。` : `${bad} 项保护不完整。`
}

export function SandboxCheckDialog({ runtime = null, onClose }) {
  const check = sandboxCheckOf(runtime)
  const overlay = useOverlay({ label: '这台机器的保护', onClose, active: true })
  return h('div', {
    className: 'crew-overlay crew-overlay-center',
    onClick: onClose,
    ...overlay,
  },
  h('div', {
    className: 'crew-dialog crew-sandbox-check',
    onClick: event => event.stopPropagation(),
  },
  h('div', { className: 'crew-dialog-heading' },
    h('h2', null, '这台机器的保护')),
  h('div', { className: 'crew-sandbox-check-body' },
    h('p', { className: 'crew-sandbox-check-summary' }, summaryOf(check)),
    check.checked && check.at !== null
      ? h('p', { className: 'crew-field-hint' }, `检查时间：${dateTimeOf(check.at)}`)
      : null,
    check.checked && check.rows.length > 0
      ? h('ul', { className: 'crew-sandbox-check-list' },
        check.rows.map(row => h('li', { key: row.id, className: 'crew-sandbox-check-row' },
          h('span', null, row.label),
          h('b', { 'data-state': row.state }, STATE_WORD[row.state]))))
      : null,
    check.checked
      ? h('p', { className: 'crew-field-hint' }, '房间里的每一步都以这份检查为准。')
      : h('p', { className: 'crew-field-hint' }, '房间里的每一步仍按边界执行；检查结果出来后会列在这里。')),
  h('div', { className: 'crew-dialog-foot' },
    h('button', {
      type: 'button',
      className: 'crew-accept crew-dialog-primary',
      onClick: onClose,
    }, '知道了'))))
}
