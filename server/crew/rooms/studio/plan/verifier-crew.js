// 验收员开几位、开谁，不该是规划师猜的：它能从阶段结构算出来，
// 引擎和模型又只有这台机器知道。规划师只写执行官，平台按这份规则开验收员。
import { engineReady } from '../../../../../shared/engine-readiness.js'
import { parseVerifierPool, verifierKeyOf } from '../../../../../shared/verifier-pool.js'
import { isProtectedPath } from '../../../protected-files.js'

// 高风险是机械可判的：同一阶段并行改文件，或改到依赖/锁文件/CI/.env。
export const highRiskOf = stages => (Array.isArray(stages) ? stages : []).some(stage => (
  (Array.isArray(stage?.packages) ? stage.packages.length : 0) >= 2 ||
  (Array.isArray(stage?.packages) ? stage.packages : []).some(item => (
    (Array.isArray(item?.files) ? item.files : []).some(isProtectedPath)
  ))
))

export const verifierSlotsOf = stages => (highRiskOf(stages) ? 2 : 1)

const vendorOf = item => item?.engine ?? item?.id ?? ''
const modelOf = item => (typeof item?.models?.default === 'string' ? item.models.default : '')
// 点名的模型可以在默认里，也可以在这台机器给出的清单里（claude 只报 source: cli）。
const offersModel = (item, model) => {
  if (typeof model !== 'string' || model === '') return true
  const offered = [modelOf(item), ...(Array.isArray(item?.models?.options)
    ? item.models.options.map(option => (typeof option?.id === 'string' ? option.id : ''))
    : [])]
  return offered.includes(model)
}

// 默认一位；高风险两位。优先和执行官不同厂商，也优先探针实测过的模型；
// 都不够时才用同厂商（并如实标注自查），不拿一个已知误放率过高的模型凑数。
export const planVerifierCrew = ({ stages, executors = [], instances = [], pool = null, prefer = null }) => {
  const slots = verifierSlotsOf(stages)
  const byId = new Map(instances.map(item => [item.id, item]))
  const executorVendors = new Set(executors.map(member => vendorOf(byId.get(member.engine) ?? member)))
  const parsed = parseVerifierPool(pool)
  const rankOf = item => {
    const status = parsed?.models?.[verifierKeyOf({ engine: item.id, model: modelOf(item) })]?.status
    return status === 'eligible' ? 0 : status === 'excluded' ? 2 : 1
  }
  const independent = item => !executorVendors.has(item.vendor)
  const candidates = instances
    .filter(item => item?.available !== false && typeof item?.id === 'string' && item.id !== '')
    .filter(item => engineReady(item, { requireActing: true }))
    .map(item => ({ engine: item.id, model: modelOf(item), vendor: vendorOf(item), rank: rankOf(item) }))
    .filter(item => item.rank < 2)
    // 先保独立厂商，再按探针实测排序；同一个引擎不能因为“测过”就压过厂商隔离。
    .sort((left, right) => (Number(independent(right)) - Number(independent(left))) || (left.rank - right.rank))
  if (candidates.length === 0) {
    return { error: '这台机器上没有可用的验收员模型；先装一个能读文件、跑命令的 Agent。' }
  }
  // 人可以在建房时点名验收员（评测、专用机器）：点到了就用它，没点到仍按上面的规则挑。
  const preferred = prefer === null || typeof prefer?.engine !== 'string'
    ? null
    : candidates.find(item => item.engine === prefer.engine && offersModel(byId.get(item.engine) ?? {}, prefer.model)) ?? null
  const ordered = preferred === null ? candidates : [preferred, ...candidates.filter(item => item !== preferred)]
  const picked = []
  const usedVendors = new Set()
  for (const candidate of ordered) {
    if (picked.length >= slots) break
    if (usedVendors.has(candidate.vendor)) continue
    picked.push(candidate)
    usedVendors.add(candidate.vendor)
  }
  // 只有一家厂商时，第二位只能同厂商；这是事实，交给房间标注自查。
  for (const candidate of ordered) {
    if (picked.length >= slots) break
    if (!picked.includes(candidate)) picked.push(candidate)
  }
  const names = ['验收员', '验收员乙']
  const verifiers = picked.map((candidate, index) => ({
    engine: candidate.engine,
    model: candidate.model,
    name: names[index] ?? `验收员${index + 1}`,
  }))
  return {
    slots,
    verifiers,
    // 和执行官同厂商：这一轮是模型自查，不算独立复核。
    selfReview: picked.some(candidate => executorVendors.has(candidate.vendor)),
  }
}
