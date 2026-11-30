// 验收员开几位、开谁，不该是规划师猜的：它能从阶段结构算出来，
// 引擎和模型又只有这台机器知道。规划师只写执行官，平台按这份规则开验收员。
import { engineReady } from '../../../../../shared/engine-readiness.js'
import { isProtectedPath } from '../../../protected-files.js'

// 高风险是机械可判的：同一阶段并行改文件，或改到依赖/锁文件/CI/.env。它决定开几位验收员。
export const highRiskOf = stages => (Array.isArray(stages) ? stages : []).some(stage => (
  (Array.isArray(stage?.packages) ? stage.packages.length : 0) >= 2 ||
  (Array.isArray(stage?.packages) ? stage.packages : []).some(item => (
    (Array.isArray(item?.files) ? item.files : []).some(isProtectedPath)
  ))
))

export const verifierSlotsOf = stages => (highRiskOf(stages) ? 2 : 1)

const vendorOf = item => item?.engine ?? item?.id ?? ''
const modelOf = item => (typeof item?.models?.default === 'string' ? item.models.default : '')
const offersModel = (item, model) => {
  if (typeof model !== 'string' || model === '') return true
  if (item?.models?.source === 'cli') return true
  const offered = [modelOf(item), ...(Array.isArray(item?.models?.options)
    ? item.models.options.map(option => (typeof option?.id === 'string' ? option.id : ''))
    : [])]
  return offered.includes(model)
}

// 验收能力不做检测：默认每台引擎都按它最强的状态用。这里只按结构挑人——
// 开几位、优先不同程序、点名的优先；不按过往记录排序，也不因为“没测过”拒人。
export const planVerifierCrew = ({ stages, executors = [], instances = [], prefer = null }) => {
  const slots = highRiskOf(stages) ? 2 : 1
  const byId = new Map(instances.map(item => [item.id, item]))
  const executorVendors = new Set(executors.map(member => vendorOf(byId.get(member.engine) ?? member)))
  const independent = item => !executorVendors.has(item.vendor)
  const candidates = instances
    .filter(item => item?.available !== false && typeof item?.id === 'string' && item.id !== '')
    .filter(item => engineReady(item, { requireActing: true }))
    .map(item => ({ engine: item.id, model: modelOf(item), vendor: vendorOf(item) }))
    .sort((left, right) => Number(independent(right)) - Number(independent(left)))
  if (candidates.length === 0) {
    return { error: '这台机器上没有可用的验收员模型；先装一个能读文件、跑命令的 Agent。' }
  }
  const preferredMatch = prefer === null || typeof prefer?.engine !== 'string'
    ? undefined
    : candidates.find(item => item.engine === prefer.engine && offersModel(byId.get(item.engine) ?? {}, prefer.model))
  const preferred = preferredMatch === undefined
    ? null
    : (typeof prefer.model === 'string' && prefer.model.trim() !== ''
      ? { ...preferredMatch, model: prefer.model.trim() }
      : preferredMatch)
  const ordered = preferred === null ? candidates : [preferred, ...candidates.filter(item => item !== preferred)]
  const picked = []
  const usedVendors = new Set()
  for (const candidate of ordered) {
    if (picked.length >= slots) break
    if (usedVendors.has(candidate.vendor)) continue
    picked.push(candidate)
    usedVendors.add(candidate.vendor)
  }
  for (const candidate of ordered) {
    if (picked.length >= slots) break
    if (!picked.includes(candidate)) picked.push(candidate)
  }
  const names = ['验收员', '验收员乙']
  return {
    slots,
    verifiers: picked.map((candidate, index) => ({
      engine: candidate.engine,
      model: candidate.model,
      name: names[index] ?? `验收员${index + 1}`,
    })),
    // 和执行官同程序：这是事实，交付卡照实写。
    selfReview: picked.some(candidate => executorVendors.has(candidate.vendor)),
  }
}
