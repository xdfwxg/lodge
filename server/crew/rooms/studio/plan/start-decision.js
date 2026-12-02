import { STAGE_STATE } from '../../../../../shared/states.js'

// 第一次开工只有三种结果：直接开阶段、交给一位成员开口、或者暂时没有可做的事。
// 这里只做判断；真正的开阶段、跑套件、发消息由 runtime 执行。
export const decideStart = ({
  room,
  plan = null,
  align = false,
  workers = [],
  lead = null,
  worker = null,
} = {}) => {
  const stages = Array.isArray(room?.stages) ? room.stages : []
  const activeStage = stages.findIndex(stage => stage?.state === STAGE_STATE.active)
  if (plan !== null || (!align && workers.length > 1)) {
    return activeStage >= 0
      ? { action: 'start-stage', stageIndex: activeStage }
      : { action: 'none' }
  }
  const target = align ? lead : worker
  if (target === null || target === undefined || typeof target.id !== 'string' || target.id === '') {
    return { action: 'none' }
  }
  return {
    action: 'send',
    stageIndex: activeStage >= 0 ? activeStage : 0,
    targetMemberId: target.id,
    intent: align ? 'align' : 'handoff',
    align: align === true,
  }
}
