// 视觉能力是这台机器的事实，不是猜的：真的让还没声明图片能力的引擎看一张图，再选人。
// 触发点只来自执行官要读的输入：目标带 <attached-image>，或方案声明了 plan.visualInputs。
// 交付视觉不再触发探测：机器判客观、人判主观，验收员不需要眼睛。
// 只在真的需要看图的房间里跑；结果由基座缓存在引擎事实上，同一版二进制不重复付。
import { instancesAtNeed } from './instances.js'
import { engineReady } from '../../shared/engine-readiness.js'

const probeCandidatesOf = instances => (Array.isArray(instances) ? instances : [])
  .filter(item => item?.available === true
    && engineReady(item, { requireActing: true })
    && item.capabilities?.images !== true
    && item.capabilities?.imagesChecked !== true)

export const probeVisionForTask = async ({ engine, instances, visual = false } = {}) => {
  if (visual !== true || typeof engine?.probeVision !== 'function') return instances
  const candidates = probeCandidatesOf(instances)
  if (candidates.length === 0) return instances
  await Promise.allSettled(candidates.map(item => engine.probeVision(item.id)))
  // 探测结果已经写进引擎事实；重新读一遍时保留边界自检的事实。
  return instancesAtNeed(engine)
}

// 引擎的图片能力探测完要回填到成员身体：提示词读的是成员身体，不读引擎事实。
// 只返回真正变化的那几条；没变化就不写房间。
export const memberVisionUpdates = ({ members = [], instances = [] } = {}) => {
  const byEngine = new Map(
    (Array.isArray(instances) ? instances : [])
      .filter(item => typeof item?.id === 'string' && item.id !== '')
      .map(item => [item.id, item]),
  )
  const updates = []
  for (const member of Array.isArray(members) ? members : []) {
    const instance = byEngine.get(member?.body?.engine)
    if (instance === undefined) continue
    const images = instance.capabilities?.images === true
    const imagesChecked = instance.capabilities?.imagesChecked === true
    const current = member?.body?.capabilities ?? {}
    if (current.images === images && current.imagesChecked === imagesChecked) continue
    updates.push({ memberId: member.id, images, imagesChecked })
  }
  return updates
}

export const syncMemberVision = ({ store, roomId, instances } = {}) => {
  const room = typeof store?.readRoom === 'function' ? store.readRoom(roomId) : null
  if (room === null || room === undefined) return null
  const updates = memberVisionUpdates({ members: room.members, instances })
  if (updates.length === 0) return null
  return store.updateRoom(roomId, current => {
    const byId = new Map(updates.map(item => [item.memberId, item]))
    let changed = false
    current.members = (Array.isArray(current.members) ? current.members : []).map(member => {
      const update = byId.get(member.id)
      if (update === undefined) return member
      changed = true
      const body = member.body ?? {}
      return {
        ...member,
        body: {
          ...body,
          capabilities: {
            ...(body.capabilities ?? {}),
            images: update.images,
            imagesChecked: update.imagesChecked,
          },
        },
      }
    })
    return changed ? { events: [] } : null
  })
}

// 一组候选里有没有一双能看的眼睛。未知和确认看不见分开：
// 探测失败、没 probe 的机器不能冒充“没有”，那是三态原则的底线。
export const visionGapOf = (instances = []) => {
  const list = (Array.isArray(instances) ? instances : []).filter(item => item !== null && item !== undefined)
  if (list.some(item => item?.capabilities?.images === true)) return 'available'
  if (list.length > 0 && list.every(item => item?.capabilities?.imagesChecked === true)) return 'unavailable'
  return 'unknown'
}

// 执行官要不要眼睛，只看输入：目标带图，或方案声明了视觉输入。
// 交付视觉是机器判客观还是人判主观，由 shared/contract.js 的 visualClauseIdsOf 按 kind 分类。
export const visionRequirementOf = ({ goal = '', plan = null } = {}) => {
  const visualInputs = Array.isArray(plan?.visualInputs) ? plan.visualInputs : []
  const attached = /<attached-image\b/.test(String(goal ?? ''))
  return { workerInput: attached || visualInputs.length > 0 }
}
