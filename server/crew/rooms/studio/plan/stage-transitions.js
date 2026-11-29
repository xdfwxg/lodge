// 阶段状态的转移只有这一份：谁把一步标成 active / passed，都调这里，不再各写一遍
// `current.stages[i].state = ...`。改转移只改这一个文件，事件形状也在这里定。
import { STAGE_STATE } from '../../../../../shared/states.js'
import { FINAL_TITLE } from './stage-plan.js'

// 签掉一步：这一步 passed；第一个 pending 的下一步变成 active。
// 最后一道「验收与结论」是系统收尾阶段：签掉最后一个工作阶段时一起确认，不让人为同一个判断点两次。
export const passStage = (round, stageIndex, { at = Date.now(), by = null } = {}) => {
  const stages = Array.isArray(round?.stages) ? round.stages : []
  const stage = stages[stageIndex]
  if (stage === undefined || stage.state !== STAGE_STATE.active) return null
  stage.state = STAGE_STATE.passed
  stage.passedAt = at
  const events = [{ type: 'stage.passed', payload: { stage: stageIndex, kind: stage.kind, by } }]
  let next = stages.findIndex(item => item.state === STAGE_STATE.pending)
  let mergedFinal = -1
  if (next >= 0 && next === stages.length - 1 && stages[next].title === FINAL_TITLE) {
    mergedFinal = next
    stages[next].state = STAGE_STATE.passed
    stages[next].passedAt = at
    events.push({ type: 'stage.passed', payload: { stage: next, kind: stages[next].kind, by } })
    next = -1
  }
  if (next >= 0) {
    stages[next].state = STAGE_STATE.active
    stages[next].activatedAt = at
  }
  return { events, next, mergedFinal }
}

// 退回某一步：目标步回到 active（保留它自己的起点），后面的步全部回到 pending。
export const rewindTo = (round, stageIndex, { at = Date.now() } = {}) => {
  const stages = Array.isArray(round?.stages) ? round.stages : []
  const target = stages[stageIndex]
  if (target === undefined || target.state === STAGE_STATE.pending) return null
  for (let at2 = stageIndex; at2 < stages.length; at2 += 1) {
    if (at2 === stageIndex) {
      stages[at2].state = STAGE_STATE.active
      stages[at2].activatedAt = at
      continue
    }
    stages[at2].state = STAGE_STATE.pending
    delete stages[at2].activatedAt
  }
  return { events: [{ type: 'stage.rewind', payload: { stage: stageIndex } }] }
}

// 开一步：pending 的一步变 active；时间只用第一次记下的（重做不重置起点）。
export const activateStage = (round, stageIndex, { at = Date.now() } = {}) => {
  const stage = Array.isArray(round?.stages) ? round.stages[stageIndex] : undefined
  if (stage === undefined || stage.state !== STAGE_STATE.pending) return null
  stage.state = STAGE_STATE.active
  if (!Number.isFinite(stage.activatedAt)) stage.activatedAt = at
  return { events: [{ type: 'stage.activated', payload: { stage: stageIndex } }], next: stageIndex }
}
