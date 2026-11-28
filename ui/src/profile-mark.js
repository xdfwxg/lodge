import { createElement as h } from 'react'
import { profileInitial } from './profile.js'

// 有名字就显示首字；没名字才退回人形。
export function ProfileMark({ profile }) {
  if (typeof profile?.avatar === 'string' && profile.avatar !== '') {
    return h('img', { src: profile.avatar, alt: '' })
  }
  const name = typeof profile?.name === 'string' ? profile.name.trim() : ''
  if (name !== '') return profileInitial(profile)
  return h('svg', {
    viewBox: '0 0 24 24',
    width: 16,
    height: 16,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.7,
    strokeLinecap: 'round',
    'aria-hidden': 'true',
  },
  h('circle', { cx: 12, cy: 8.5, r: 3.6 }),
  h('path', { d: 'M5 20c0-3.8 3.4-5.7 7-5.7s7 1.9 7 5.7' }))
}
