// 验收员开几位、开谁，不该是规划师猜的：它能从阶段结构算出来，
// 引擎和模型又只有这台机器知道。规划师只写执行官，平台按这份规则开验收员。
import { engineReady } from '../../../../../shared/engine-readiness.js'
import { parseVerifierPool, verifierKeyOf } from '../../../../../shared/verifier-pool.js'
import { isProtectedPath } from '../../../protected-files.js'

// 高风险是机械可判的：同一阶段并行改文件，或改到依赖/锁文件/CI/.env。它决定开几位验收员。
export const highRiskOf = stages => (Array.isArray(stages) ? stages : []).some(stage => (
  (Array.isArray(stage?.packages) ? stage.packages.length : 0) >= 2 ||
  (Array.isArray(stage?.packages) ? stage.packages : []).some(item => (
    (Array.isArray(item?.files) ? item.files : []).some(isProtectedPath)
  ))
))

// 要不要用强模型验收：高风险，或契约里有只能人判的要求。它只决定用多贵的脑子，不改人数。
// 判什么早就由“平台判得了吗”定死了；低风险步骤用小快模型，复核没跑完会换回强模型重来。
export const strongVerifierOf = (stages, contract = null) => (
  highRiskOf(stages) ||
  (Array.isArray(contract?.outcomes) ? contract.outcomes : [])
    .some(outcome => outcome?.acceptance?.kind === 'judgment')
)

export const verifierSlotsOf = stages => (highRiskOf(stages) ? 2 : 1)

const vendorOf = item => item?.engine ?? item?.id ?? ''
const modelOf = item => (typeof item?.models?.default === 'string' ? item.models.default : '')
// 点名的模型可以在默认里，也可以在这台机器给出的清单里（claude 只报 source: cli）。
const offersModel = (item, model) => {
  if (typeof model !== 'string' || model === '') return true
  // 模型由 CLI 自己配置的引擎（claude）列不出清单：点名的模型原样交给它，不在这里否掉。
  if (item?.models?.source === 'cli' || item?.models?.fast === model) return true
  const offered = [modelOf(item), ...(Array.isArray(item?.models?.options)
    ? item.models.options.map(option => (typeof option?.id === 'string' ? option.id : ''))
    : [])]
  return offered.includes(model)
}

// 默认一位；高风险两位。优先和执行官不同厂商，也优先探针实测过的模型；
// 都不够时才用同厂商（并如实标注自查），不拿一个已知误放率过高的模型凑数。
export const planVerifierCrew = ({ stages, contract = null, executors = [], instances = [], pool = null, prefer = null }) => {
  const slots = highRiskOf(stages) ? 2 : 1
  const byId = new Map(instances.map(item => [item.id, item]))
  const executorVendors = new Set(executors.map(member => vendorOf(byId.get(member.engine) ?? member)))
  const parsed = parseVerifierPool(pool)
  // 这次复核的依据是哪一类事实：探针实测过（eligible）、测过但次数不够（insufficient）、
  // 没有任何记录（untested）。它是这个 agent 身体的证据，判定上要如实标出来。
  const statusOf = (engine, model) => parsed?.models?.[verifierKeyOf({ engine, model })]?.status
  const basisFrom = status => (status === 'eligible' ? 'eligible' : status === 'insufficient' ? 'insufficient' : 'untested')
  const basisOf = item => basisFrom(statusOf(item.id, modelOf(item)))
  const rankOf = item => {
    const status = statusOf(item.id, modelOf(item))
    if (status === 'excluded') return 2
    return status === 'eligible' ? 0 : 1
  }
  const independent = item => !executorVendors.has(item.vendor)
  const candidates = instances
    .filter(item => item?.available !== false && typeof item?.id === 'string' && item.id !== '')
    .filter(item => engineReady(item, { requireActing: true }))
    .map(item => ({
      engine: item.id,
      model: modelOf(item),
      // 引擎自己声明的“小快模型”（claude 的 CLI 配置里有）：低风险步骤用它验收。
      fast: typeof item?.models?.fast === 'string' ? item.models.fast : '',
      vendor: vendorOf(item),
      rank: rankOf(item),
      basis: basisOf(item),
    }))
    .filter(item => item.rank < 2)
    // 先保独立厂商，再按探针实测排序；同一个引擎不能因为“测过”就压过厂商隔离。
    .sort((left, right) => (Number(independent(right)) - Number(independent(left))) || (left.rank - right.rank))
  if (candidates.length === 0) {
    return { error: '这台机器上没有可用的验收员模型；先装一个能读文件、跑命令的 Agent。' }
  }
  // 人可以在建房时点名验收员（评测、专用机器）：点到了就用它，没点到仍按上面的规则挑。
  const preferredMatch = prefer === null || typeof prefer?.engine !== 'string'
    ? undefined
    : candidates.find(item => item.engine === prefer.engine && offersModel(byId.get(item.engine) ?? {}, prefer.model))
  // 点名的模型要真的用上：以前找到引擎就把它放进去，模型字段被换成引擎默认，--verifier-model 形同虚设。
  // 点名的模型永远优先于风险分级：那是人的明确要求，不是默认值。
  const preferred = preferredMatch === undefined
    ? null
    : (typeof prefer.model === 'string' && prefer.model.trim() !== ''
      ? { ...preferredMatch, model: prefer.model.trim(), fast: false }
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
  // 只有一家厂商时，第二位只能同厂商；这是事实，交给房间标注自查。
  for (const candidate of ordered) {
    if (picked.length >= slots) break
    if (!picked.includes(candidate)) picked.push(candidate)
  }
  const names = ['验收员', '验收员乙']
  // 低风险（一位验收员、没有只能人判的要求、没有并行包和受保护文件）时用引擎的小快模型：
  // 判什么早就由“平台判得了吗”定死了，这里只决定用多贵的脑子。高风险一步不动。
  const useFast = !strongVerifierOf(stages, contract)
  const verifiers = picked.map((candidate, index) => {
    // 点名给过模型的（fast: false）不再替换成小快模型；只有引擎自己声明的才换。
    const fast = useFast && index === 0 &&
      typeof candidate.fast === 'string' && candidate.fast !== '' && candidate.fast !== candidate.model
    return {
      engine: candidate.engine,
      model: fast ? candidate.fast : candidate.model,
      name: names[index] ?? `验收员${index + 1}`,
      // 复核依据跟着真正派出去的那个模型走：换成小快模型时，依据按它的记录算。
      basis: fast ? basisFrom(statusOf(candidate.engine, candidate.fast)) : candidate.basis,
      // 记下这一位用的是快模型：复核没跑完时平台要换回强模型再来。
      ...(fast ? { fast: true } : {}),
    }
  })
  return {
    slots,
    verifiers,
    // 和执行官同厂商：这一轮是模型自查，不算独立复核。
    selfReview: picked.some(candidate => executorVendors.has(candidate.vendor)),
  }
}
