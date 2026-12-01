// 这一轮的边界：从计划和房间策略推出“能碰什么”，再把这台机器的保护检查结果附上。
// 只归一化事实，不做决定；要不要开工由工作室的规划阶段判，界面只把同一份事实画出来。
import { roomPolicyOf } from './room-policy.js'

const list = value => (Array.isArray(value) ? value : [])
const clean = value => (typeof value === 'string' ? value.trim() : '')

// 每一步能写哪些文件：包的并集；包只给目录也按目录算。
export const boundaryStepsOf = plan => list(plan?.stages).map((stage, index) => ({
  index,
  title: clean(stage?.title),
  files: [...new Set(list(stage?.packages)
    .flatMap(pkg => list(pkg?.files))
    .map(clean)
    .filter(file => file !== ''))],
}))

// 机器的保护检查：只有“这台机器的这个后端”跑出来的报告才算数。
// 报告来自别的后端：宁可当作没检查过，也不拿旧事实冒充这一回合的保证。
export const sandboxFactsOf = ({ capabilities = null, backend = null, profile = 'strict' } = {}) => {
  const report = capabilities !== null && typeof capabilities === 'object' ? capabilities : null
  const reportedBackend = clean(report?.backend)
  const fresh = report !== null && reportedBackend !== '' && reportedBackend === backend
  const gaps = fresh && Array.isArray(report.profiles?.[profile]?.gaps) ? report.profiles[profile].gaps : []
  return {
    checked: fresh,
    backend: fresh ? reportedBackend : (clean(backend) || null),
    profile,
    gaps,
  }
}

export const boundaryOf = ({ plan = null, room = null, facts = null } = {}) => {
  const policy = room === null || room === undefined ? null : roomPolicyOf(room)
  return {
    steps: boundaryStepsOf(plan),
    reads: 'repo',
    // 房间策略只有两种：只连模型，或模型 + 允许的网站（都走代理）。
    network: policy?.network === 'model' ? 'model' : 'proxy',
    checked: facts?.checked === true,
    backend: facts?.backend ?? null,
    profile: facts?.profile ?? 'strict',
    gaps: Array.isArray(facts?.gaps) ? facts.gaps : [],
  }
}

// 开工前要拦的：报告里明确说“做不到”的硬保证。degraded 是能做但弱，留给回执说。
export const unsupportedGapsOf = boundary => list(boundary?.gaps)
  .filter(gap => gap?.hard !== false && gap?.state === 'unsupported')
