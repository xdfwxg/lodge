import { createElement as h } from 'react'
import { useMediaQuery } from '../../media-query.js'
import { BoundaryCard } from './boundary-card.js'
import { StudioResultPreview } from './preview-data.js'

const boundaryLabelOf = boundary => {
  const gaps = Array.isArray(boundary?.gaps) ? boundary.gaps : []
  if (boundary?.checked !== true) return '本机保护还没检查过'
  return gaps.length > 0 ? `${gaps.length} 项保护不完整` : '本机保护齐全'
}

const previewLabelOf = delivery => {
  const artifact = Array.isArray(delivery?.artifacts) ? delivery.artifacts[0] : null
  const path = artifact?.relativePath ?? artifact?.path ?? ''
  return path === '' ? '结果' : String(path).split('/').pop()
}

// 窄屏不弹层：预览和边界收在输入条上方，需要时展开，位置固定、不遮住正在写的话。
export function StudioContextDock({ room, onRead = null }) {
  const narrow = useMediaQuery('(max-width: 760px)')
  if (!narrow) return null
  const boundary = room?.workRound?.boundary ?? null
  const delivery = room?.delivery ?? null
  if (boundary === null && delivery === null) return null
  return h('div', { className: 'studio-context-dock', role: 'group', 'aria-label': '房间上下文' },
    delivery === null
      ? null
      : h('details', { className: 'studio-context-item studio-context-preview' },
        h('summary', null, `预览 · ${previewLabelOf(delivery)}`),
        h('div', { className: 'studio-context-body' }, h(StudioResultPreview, { delivery, onRead }))),
    boundary === null
      ? null
      : h('details', { className: 'studio-context-item studio-context-boundary' },
        h('summary', null, `边界 · ${boundaryLabelOf(boundary)}`),
        h('div', { className: 'studio-context-body' }, h(BoundaryCard, { boundary }))))
}
