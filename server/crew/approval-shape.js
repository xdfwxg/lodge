// 一步的形状：人批准一次“这一类外部动作”，这一步里同类的动作就按那次批准放行，不再逐条出卡。
// 换一步、换一类都要重新问；判定只看两件事实——哪一步、哪一类，不猜意图。
// 名字叫形状，因为它批的是背景，不是每一次按键：这一步允许推送，不等于允许删数据。
import { STAGE_STATE } from '../../shared/states.js'

const stageKey = stage => String(stage)

// 这一步是哪一步：只认正在做的那一步工作；聊天室没有这一步，一律逐次问。
export const shapeStageOf = room => {
  const stages = Array.isArray(room?.stages) ? room.stages : []
  const at = stages.findIndex(stage => (
    stage?.state === STAGE_STATE.active && (stage?.kind === 'deliverable' || stage?.kind === undefined)
  ))
  return at >= 0 ? at : null
}

export const shapeKindsOf = (room, stage) => {
  if (stage === null || stage === undefined) return []
  const list = room?.shapeApprovals?.[stageKey(stage)]?.kinds
  return Array.isArray(list) ? list : []
}

// “change”是最小粒度的那一类（每一步都问）：它不参与按步放行，否则等于把房间设成不问。
export const shapeAllows = (room, stage, kind) => (
  typeof kind === 'string' && kind !== '' && kind !== 'change' && shapeKindsOf(room, stage).includes(kind)
)

// 纯函数：返回新的形状表；同一个阶段同一类不重复记。
export const withShapeGrant = (shapes, stage, kind, at = Date.now()) => {
  if (stage === null || stage === undefined || typeof kind !== 'string' || kind === '') return shapes ?? {}
  const key = stageKey(stage)
  const current = shapes?.[key] ?? {}
  const kinds = Array.isArray(current.kinds) ? current.kinds : []
  return {
    ...(shapes ?? {}),
    [key]: {
      kinds: kinds.includes(kind) ? kinds : [...kinds, kind],
      at: typeof current.at === 'number' ? current.at : at,
    },
  }
}
