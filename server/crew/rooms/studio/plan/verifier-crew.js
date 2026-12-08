// 验收员开几位、开谁，不该是规划师猜的：它能从阶段结构算出来，
// 引擎和模型又只有这台机器知道。规划师只写执行官，平台按这份规则开验收员。
import { engineReady } from '../../../../../shared/engine-readiness.js'
import { engineFitsRoom } from '../../../../../shared/engine-fit.js'
import { isProtectedPath } from '../../../protected-files.js'
import { visionGapOf } from '../../../vision.js'

// 高风险是机械可判的：同一阶段并行改文件，或改到依赖/锁文件/CI/.env。它决定开几位验收员。
export const highRiskOf = stages => (Array.isArray(stages) ? stages : []).some(stage => (
  (Array.isArray(stage?.packages) ? stage.packages.length : 0) >= 2 ||
  (Array.isArray(stage?.packages) ? stage.packages : []).some(item => (
    (Array.isArray(item?.files) ? item.files : []).some(isProtectedPath)
  ))
))

export const verifierSlotsOf = stages => (highRiskOf(stages) ? 2 : 1)

const vendorOf = item => item?.engine ?? item?.id ?? ''

// 验收能力不做通用检测：默认每台引擎都按它最强的状态用；视觉是唯一例外，
// 契约要求机器看效果时，先用探测到的图片能力把“能不能看”确认下来。
// 这里只按结构挑人——开几位、优先不同程序、点名的优先；不按过往记录排序，也不因为“没测过”拒人。
export const planVerifierCrew = ({ stages, executors = [], instances = [], prefer = null, requiresVision = false }) => {
  const slots = highRiskOf(stages) ? 2 : 1
  const byId = new Map(instances.map(item => [item.id, item]))
  const executorVendors = new Set(executors.map(member => vendorOf(byId.get(member.engine) ?? member)))
  const independent = item => !executorVendors.has(item.vendor)
  // 视觉交付先保有眼睛；其它交付独立优先。
  // 两件事只能保一个时，要让任务性质决定谁先，而不是让验收员的优先级永远固定。
  const seesImages = item => item?.capabilities?.images === true
  const needsVision = requiresVision === true
  const eligible = instances
    .filter(item => item?.available !== false && typeof item?.id === 'string' && item.id !== '')
    .filter(item => engineReady(item, { requireActing: true }))
    // 验收员只连模型：自己的控制面放不进来、或没声明控制面的，都开不了这个位置。
    .filter(item => engineFitsRoom(item, null, { role: 'verifier' }))
  const candidates = eligible
    .map(item => ({ engine: item.id, vendor: vendorOf(item), vision: seesImages(item) }))
    .sort((left, right) => (
      (needsVision ? Number(right.vision) - Number(left.vision) : 0) ||
      Number(independent(right)) - Number(independent(left)) ||
      Number(right.vision) - Number(left.vision)
    ))
  if (candidates.length === 0) {
    return { error: '这台机器上没有可用的验收员模型；先装一个能读文件、跑命令的 Agent。' }
  }
  // 要看图却没有一双能看的眼睛：不是组队偏好问题，是这一步做不了。停给人，不找个看不见的签字。
  // “还没确认”和“确认看不见”分开说：探测失败不等于这台机器没有眼睛。
  if (needsVision) {
    const visionState = visionGapOf(eligible)
    if (visionState !== 'available') {
      return {
        error: visionState === 'unknown'
          ? '这一步要看效果图，但这台机器上还没确认谁能看图。'
          : '这一步要看效果图，但这台机器上没有能看图的验收员。',
        visionState,
      }
    }
  }
  // 视觉要求落在最终这组人身上，不是落在候选池上：看不见的验收员不进这一拍，
  // 否则“至少有一位能看”仍会让另一位盲验收员签字。
  const pool = needsVision ? candidates.filter(candidate => candidate.vision) : candidates
  // 点名只点引擎：模型由那台引擎自己决定。视觉任务里点名的盲验收员不能顶掉能看的，
  // 否则“有眼睛”只停留在排序上，实际还是让看不见的人签字。
  const pinned = prefer === null || typeof prefer?.engine !== 'string'
    ? null
    : (pool.find(item => item.engine === prefer.engine) ?? null)
  const preferred = pinned !== null && (!needsVision || pinned.vision) ? pinned : null
  const ordered = preferred === null ? pool : [preferred, ...pool.filter(item => item !== preferred)]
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
      name: names[index] ?? `验收员${index + 1}`,
    })),
    // 和执行官同程序：这是事实，交付卡照实写。
    selfReview: picked.some(candidate => executorVendors.has(candidate.vendor)),
  }
}
