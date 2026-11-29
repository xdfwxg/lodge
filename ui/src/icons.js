import { createElement as h } from 'react'

export const ReturnIcon = () => h('svg', {
  width: 18,
  height: 18,
  viewBox: '0 0 20 20',
  'aria-hidden': true,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.4,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
}, h('path', { d: 'M16 5.5v4.5a3 3 0 0 1-3 3H4.5' }), h('path', { d: 'M8 9l-3.5 4 3.5 4' }))

export const PlusIcon = () => h('svg', {
  width: 16,
  height: 16,
  viewBox: '0 0 20 20',
  'aria-hidden': true,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round',
}, h('path', { d: 'M10 4.5v11M4.5 10h11' }))

export const StopIcon = () => h('svg', {
  width: 18,
  height: 18,
  viewBox: '0 0 20 20',
  'aria-hidden': true,
  fill: 'currentColor',
}, h('rect', { x: 4, y: 4, width: 12, height: 12, rx: 2.5 }))

export const DownloadIcon = () => h('svg', {
  width: 18,
  height: 18,
  viewBox: '0 0 20 20',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
}, [
  h('path', { key: 'a', d: 'M10 3v9' }),
  h('path', { key: 'b', d: 'M6.5 8.5 10 12l3.5-3.5' }),
  h('path', { key: 'c', d: 'M4 15.5h12' }),
])

export const PauseIcon = () => h('svg', {
  width: 18,
  height: 18,
  viewBox: '0 0 20 20',
  'aria-hidden': true,
  fill: 'currentColor',
}, [
  h('rect', { key: 'a', x: 5, y: 4, width: 3.5, height: 12, rx: 1.5 }),
  h('rect', { key: 'b', x: 11.5, y: 4, width: 3.5, height: 12, rx: 1.5 }),
])

export const ArrowDownIcon = () => h('svg', {
  width: 18,
  height: 18,
  viewBox: '0 0 20 20',
  'aria-hidden': true,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
}, h('path', { d: 'M10 5v10M5.5 10.5L10 15l4.5-4.5' }))


export const TargetIcon = () => h('svg', {
  width: 16,
  height: 16,
  viewBox: '0 0 20 20',
  'aria-hidden': true,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.6,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
}, [
  h('circle', { key: 'outer', cx: 10, cy: 10, r: 6.5 }),
  h('circle', { key: 'inner', cx: 10, cy: 10, r: 2.2 }),
])






const roleBase = {
  width: 14,
  height: 14,
  viewBox: '0 0 20 20',
  'aria-hidden': true,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.6,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
}

export const PlannerIcon = () => h('svg', roleBase, [
  h('path', { key: 'route', d: 'M5 16V11a4 4 0 0 1 4-4h6' }),
  h('path', { key: 'head', d: 'M12.5 4.5L15 7l-2.5 2.5' }),
  h('circle', { key: 'start', cx: 5, cy: 16, r: 1.1 }),
])

export const ExecutorIcon = () => h('svg', roleBase, [
  h('rect', { key: 'screen', x: 3, y: 4.5, width: 14, height: 11, rx: 2.4 }),
  h('path', { key: 'prompt', d: 'M6.5 8.5l2.2 2.2-2.2 2.2' }),
  h('path', { key: 'cursor', d: 'M11 13h3' }),
])

export const VerifierIcon = () => h('svg', roleBase, [
  h('circle', { key: 'ring', cx: 10, cy: 10, r: 6.8 }),
  h('path', { key: 'check', d: 'M7 10.2l2.1 2.1 4-4.3' }),
])

export const PersonIcon = () => h('svg', roleBase, [
  h('circle', { key: 'head', cx: 10, cy: 7.4, r: 2.7 }),
  h('path', { key: 'body', d: 'M4.8 16c.6-3 2.7-4.8 5.2-4.8s4.6 1.8 5.2 4.8' }),
])

export const CopyIcon = () => h('svg', {
  width: 16,
  height: 16,
  viewBox: '0 0 20 20',
  'aria-hidden': true,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.4,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
}, h('rect', { x: 7, y: 7, width: 9, height: 10, rx: 2 }), h('path', { d: 'M13 7V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h1' }))

export const CloseIcon = () => h('svg', {
  width: 16,
  height: 16,
  viewBox: '0 0 20 20',
  'aria-hidden': true,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.4,
  strokeLinecap: 'round',
}, h('path', { d: 'M5 5l10 10M15 5L5 15' }))

export const MoreIcon = () => h('svg', {
  width: 16,
  height: 16,
  viewBox: '0 0 20 20',
  'aria-hidden': true,
  fill: 'currentColor',
}, [
  h('circle', { key: 'a', cx: 4.5, cy: 10, r: 1.1 }),
  h('circle', { key: 'b', cx: 10, cy: 10, r: 1.1 }),
  h('circle', { key: 'c', cx: 15.5, cy: 10, r: 1.1 }),
])

export const InfoIcon = () => h('svg', {
  width: 16,
  height: 16,
  viewBox: '0 0 20 20',
  'aria-hidden': true,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.4,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
}, [
  h('circle', { key: 'ring', cx: 10, cy: 10, r: 6.8 }),
  h('path', { key: 'dot', d: 'M10 9v4.5' }),
  h('path', { key: 'cap', d: 'M10 6.4v.1' }),
])
