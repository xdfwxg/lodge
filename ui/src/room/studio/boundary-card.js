import { createElement as h } from 'react'
import { stepTitleOf } from '../../../../shared/step-label.js'

const networkWord = (network, sites) => (network === 'model'
  ? '只连模型'
  : sites.length === 0 ? '只走代理' : `能去 ${sites.length} 个开发网站`)

// 开工前的边界卡：这一轮能碰什么，这台机器的保护检查过没有。
// 只画轮次里的同一份事实（`room.workRound.boundary`），不重算、不补。
export function BoundaryCard({ boundary, collapsed = false }) {
  if (boundary === null || boundary === undefined || typeof boundary !== 'object') return null
  const steps = Array.isArray(boundary.steps) ? boundary.steps : []
  const sites = Array.isArray(boundary.sites) ? boundary.sites : []
  const engineSites = Array.isArray(boundary.engineSites) ? boundary.engineSites : []
  const gaps = Array.isArray(boundary.gaps) ? boundary.gaps : []
  const amendments = Array.isArray(boundary.amendments) ? boundary.amendments : []
  const machine = boundary.checked !== true
    ? '这台机器的保护还没检查过'
    : gaps.length > 0 ? `${gaps.length} 项保护不完整` : '本机保护齐全'
  const head = [h('span', { key: 'kicker', className: 'studio-boundary-kicker' }, '这一轮的边界'),
    h('span', { key: 'machine', className: 'studio-boundary-machine', 'data-checked': boundary.checked === true }, machine)]
  const content = [
    h('p', { key: 'line', className: 'studio-boundary-line' }, `只写方案里的工作包 · 能读仓库 · ${networkWord(boundary.network, sites)}`),
    sites.length === 0
      ? null
      : h('details', { key: 'sites', className: 'crew-fold' },
        h('summary', null, '能去哪些网站'),
        h('ul', { className: 'studio-boundary-sites' },
          sites.map(site => h('li', { key: site }, site)))),
    // 引擎启动要连的自家服务：和干活要去的网站分开写，别让人以为这一步要访问它。
    engineSites.length === 0
      ? null
      : h('details', { key: 'engine-sites', className: 'crew-fold' },
        h('summary', null, '程序自己的网络'),
        h('ul', { className: 'studio-boundary-sites' },
          engineSites.map(site => h('li', { key: site }, site)))),
    steps.length === 0
      ? null
      : h('details', { key: 'steps', className: 'crew-fold' },
        h('summary', null, '每一步能写什么'),
        h('ul', { className: 'studio-boundary-steps' },
          steps.map(step => h('li', { key: step.index },
            h('b', null, stepTitleOf(step.title) || `第 ${step.index + 1} 步`),
            h('span', null, Array.isArray(step.files) && step.files.length > 0
              ? step.files.join('、')
              : '没有点名的文件'))))),
    amendments.length === 0
      ? null
      : h('details', { key: 'amendments', className: 'crew-fold' },
        h('summary', null, `边界改过 ${amendments.length} 次`),
        h('ul', null, amendments.map((item, index) => h('li', { key: `${item.at ?? index}:${index}` },
          `${item.host ?? ''}：${item.reason ?? ''}`)))),
    gaps.length === 0
      ? null
      : h('details', { key: 'gaps', className: 'crew-fold' },
        h('summary', null, '哪些保护不完整'),
        h('ul', null, gaps.map(gap => h('li', { key: gap.id ?? gap.label },
          `${gap.label ?? gap.id}${gap.state === 'degraded' ? '（有折扣）' : ''}`))))]
  // 交付后边界是审计信息，不再占时间线的主位；折成一行，需要时再展开。
  if (collapsed) {
    return h('details', { className: 'studio-boundary studio-boundary-collapsed', 'aria-label': '这一轮的边界' },
      h('summary', { className: 'studio-boundary-head' }, ...head),
      ...content)
  }
  return h('section', { className: 'studio-boundary', 'aria-label': '这一轮的边界' },
    h('div', { className: 'studio-boundary-head' }, ...head),
    ...content)
}
