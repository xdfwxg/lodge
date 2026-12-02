// 这一轮的边界：从计划和房间策略推出“能碰什么”，再把这台机器的保护检查结果附上。
// 只归一化事实，不做决定；要不要开工由工作室的规划阶段判，界面只把同一份事实画出来。
import { networkModeOf, roomPolicyOf } from './room-policy.js'
import { normalizeSites, roomSitesOf } from './egress-scope.js'
import { PROOF_DIR, PROOF_FILE } from './proof.js'

const list = value => (Array.isArray(value) ? value : [])
const clean = value => (typeof value === 'string' ? value.trim() : '')

// 每一步能写哪些文件：包的并集；包只给目录也按目录算。
// 有工作包的一步还随交付写证明清单（根证明与分片），它不属于任何一个包，但确实可写。
// 没有包的步骤（对齐、决策）不写文件，也不列证明。
export const boundaryStepsOf = plan => list(plan?.stages).map((stage, index) => {
  const files = list(stage?.packages)
    .flatMap(pkg => list(pkg?.files))
    .map(clean)
    .filter(file => file !== '')
  return {
    index,
    title: clean(stage?.title),
    files: files.length === 0 ? [] : [...new Set([...files, PROOF_FILE, PROOF_DIR])],
  }
})

// 机器的保护检查：只有“这台机器的这个后端”跑出来的报告才算数。
// 报告来自别的后端：宁可当作没检查过，也不拿旧事实冒充这一回合的保证。
export const sandboxFactsOf = ({ capabilities = null, backend = null, profile = 'strict' } = {}) => {
  // 基座 health 的契约：只交出“这一后端跑出来的报告，或者 null”。新鲜度在基座判一次，
  // 这里不再重写一遍（旧基座没有这一项时自然就是没检查过）。
  const report = capabilities !== null && typeof capabilities === 'object' ? capabilities : null
  const gaps = report !== null && Array.isArray(report.profiles?.[profile]?.gaps) ? report.profiles[profile].gaps : []
  return {
    checked: report !== null,
    backend: clean(backend) || clean(report?.backend) || null,
    profile,
    gaps,
  }
}

export const boundaryOf = ({ plan = null, room = null, facts = null, engineSites = [] } = {}) => {
  const policy = room === null || room === undefined ? null : roomPolicyOf(room)
  return {
    steps: boundaryStepsOf(plan),
    reads: 'repo',
    // 房间策略只有两种：只连模型，或模型 + 允许的网站（都走代理）。
    network: networkModeOf(policy),
    // 允许的网站是平台维护的清单，加上这间房显式改过的网站。
    sites: roomSitesOf(room),
    // 引擎自己的控制面（codex 的 chatgpt.com）：和开发网站分开写，卡上才说得清它是谁要的。
    engineSites: networkModeOf(policy) === 'model' ? [] : normalizeSites(engineSites),
    // 边界改过的历史（主机、理由、时间）：卡上能说清“为什么有它”。
    amendments: Array.isArray(room?.egressAmendments) ? room.egressAmendments : [],
    checked: facts?.checked === true,
    backend: facts?.backend ?? null,
    profile: facts?.profile ?? 'strict',
    gaps: Array.isArray(facts?.gaps) ? facts.gaps : [],
  }
}

// 开工前要拦的：报告里明确说“做不到”的硬保证。degraded 是能做但弱，留给回执说。
export const unsupportedGapsOf = boundary => list(boundary?.gaps)
  .filter(gap => gap?.hard !== false && gap?.state === 'unsupported')
