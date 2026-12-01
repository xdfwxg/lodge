// 出网范围：房间等级决定“能不能去允许的网站”，网站清单由平台维护；
// 用户不维护域名，模型也不在运行中申请。出口代理只认“模型主机 + 这一回合的清单”。
import { networkModeOf, roomPolicyOf } from './room-policy.js'

// 标准档放行的开发网站：包源与代码托管。改这一份就改了所有标准房间的边界，
// 所以只放“写代码、装依赖”必需的；文档站、抓取工具留给以后的可抓取能力。
export const STANDARD_SITES = Object.freeze([
  'registry.npmjs.org',
  'pypi.org',
  'files.pythonhosted.org',
  'proxy.golang.org',
  'sum.golang.org',
  'crates.io',
  'static.crates.io',
  'index.crates.io',
  'github.com',
  'codeload.github.com',
  'raw.githubusercontent.com',
  'objects.githubusercontent.com',
])

export const SITE_LIMIT = 50

const list = value => (Array.isArray(value) ? value : [])
const clean = value => (typeof value === 'string' ? value.trim().toLowerCase().replace(/\.$/, '') : '')

// 只认主机名：没有协议、路径、端口、空格；至少要有一个点。
export const siteOf = value => {
  const host = clean(value)
  if (host === '' || host.length > 253) return ''
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host)) return ''
  return host
}

export const normalizeSites = value => [...new Set(list(value).map(siteOf).filter(host => host !== ''))]
  .slice(0, SITE_LIMIT)

// 这一回合的清单：只连模型的房间和验收员都没有额外网站。
// 验收员只读仓库、跑已给的检查，不需要外部网站；要读网页由规划师在方案里声明。
export const sitesOf = (policy = null, { role = '' } = {}) => {
  if (role === 'verifier') return []
  return networkModeOf(policy) === 'model' ? [] : [...STANDARD_SITES]
}

// 房间的清单：等级给的开发网站 + 人显式加进这间房的网站（带理由、有历史）。
// 验收员仍然只有模型：边界放宽不改变它的只读姿态。
export const roomSitesOf = (room = null, { role = '' } = {}) => {
  if (role === 'verifier') return []
  const base = sitesOf(room === null || room === undefined ? null : roomPolicyOf(room))
  const extra = room === null || room === undefined ? [] : normalizeSites(room.egressSites)
  return normalizeSites([...base, ...extra])
}
