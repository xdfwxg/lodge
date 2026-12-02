import { createElement as h, useState } from 'react'

// 边界外的连接被拒绝后，人只做一件事：把网站加进这间房，再跑这一步。
// 理由跟边界一起留档；没有理由就加不了。
export function DenialAllow({ host, onAllow }) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  if (!open) {
    return h('button', {
      type: 'button',
      className: 'crew-link',
      onClick: () => setOpen(true),
    }, `允许 ${host} 并重试这一步`)
  }
  return h('div', { className: 'studio-denial-allow' },
    h('input', {
      type: 'text',
      value: reason,
      placeholder: '为什么加这个网站',
      'aria-label': '为什么加这个网站',
      onChange: event => setReason(event.currentTarget.value),
    }),
    h('button', {
      type: 'button',
      className: 'crew-link',
      disabled: reason.trim() === '',
      onClick: () => {
        onAllow(reason.trim())
        setReason('')
        setOpen(false)
      },
    }, '允许并重试'))
}
