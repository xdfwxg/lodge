import { APPROVAL_STATE, STAGE_STATE } from './states.js'
import { verdictPassed } from './judgment.js'

// 人工卡的有效期：一张卡只属于产生它的阶段和重做轮次。
// 对齐 LoopForge cards.go 的 run/node/attempt 绑定（MIT）；Lodge 的 attempt = stage + rework floor。
export const reworkFloor = (messages, stageIndex) => (
  (Array.isArray(messages) ? messages : []).reduce((floor, message) => (
    message?.kind === 'rework' && (message?.meta?.stage ?? 0) === stageIndex
      ? Math.max(floor, message.seq ?? 0)
      : floor
  ), -1)
)

// 这一步当前的判定：只认重做线之后、绑定最新结果的那一条。
// 交付追溯和完成前置条件读同一份，避免“交付卡说通过，收口说没有判定”。
// 人明确放行（human_release）是一等事实：晚于当前判定的放行覆盖退回，不是验收通过。
export const currentVerdictOf = (messages, stageIndex) => {
  const list = Array.isArray(messages) ? messages : []
  const floor = reworkFloor(list, stageIndex)
  const after = list.filter(message => (message?.seq ?? 0) > floor)
  const result = after
    .filter(message => (
      message?.kind === 'evidence' &&
      (message.meta?.stage ?? 0) === stageIndex &&
      message.meta?.kind === 'result'
    ))
    .at(-1) ?? null
  const verdict = after
    .filter(message => (
      message?.kind === 'verdict' &&
      (message.meta?.stage ?? 0) === stageIndex &&
      (result === null || message.meta?.evidenceId === undefined || message.meta.evidenceId === result.id)
    ))
    .at(-1) ?? null
  const release = after
    .filter(message => (
      message?.kind === 'system' &&
      message.meta?.kind === 'human_release' &&
      (message.meta.stage ?? 0) === stageIndex
    ))
    .at(-1) ?? null
  const released = release !== null && (verdict === null || (release.seq ?? 0) > (verdict.seq ?? 0))
  return {
    result,
    verdict,
    released,
    passed: released ? true : verdict === null ? null : verdictPassed(verdict),
  }
}

const taskOf = (room, stage, memberId = null) => {
  const tasks = room?.stages?.[stage]?.tasks
  if (!Array.isArray(tasks) || tasks.length === 0) return null
  if (typeof memberId === 'string' && memberId !== '') {
    return tasks.filter(task => task?.owner === memberId).at(-1) ?? null
  }
  return tasks.at(-1)
}

const assignmentOf = task => {
  const id = task?.assignmentId ?? task?.id
  return typeof id === 'string' && id !== '' ? id : null
}

export const attemptScopeOf = ({ room, messages = [], memberId = null }) => {
  const stages = Array.isArray(room?.stages) ? room.stages : []
  const stage = stages.findIndex(item => item?.state === STAGE_STATE.active)
  if (stage < 0) return { stage: null, floor: -1, assignment: null }
  return {
    stage,
    floor: reworkFloor(messages, stage),
    assignment: assignmentOf(taskOf(room, stage, memberId)),
  }
}

export const scopeIsValid = (scope, { room, messages = [] }) => {
  if (scope === null || scope === undefined) return true
  if (!Number.isInteger(scope.stage)) return true
  const current = attemptScopeOf({ room, messages })
  if (current.stage !== scope.stage || current.floor !== scope.floor) return false
  if (typeof scope.assignment === 'string' && scope.assignment !== '') {
    const tasks = room?.stages?.[scope.stage]?.tasks
    return Array.isArray(tasks) && tasks.some(task => assignmentOf(task) === scope.assignment)
  }
  return true
}

// 卡了结的唯一账本：room.cardAnswers。回答过的、被判定失效的、基座已经不在等的，
// 都由写入方记进这一份；界面和停止逻辑不再从消息里二次推断。
export const answeredCardIds = room => new Set(
  Array.isArray(room?.cardAnswers) ? room.cardAnswers : [],
)

export const cardStateOf = (room, message, messages = []) => {
  const requestId = message?.meta?.card?.requestId
  if (typeof requestId === 'string' && answeredCardIds(room).has(requestId)) return 'answered'
  if (!scopeIsValid(message?.meta?.card?.scope, { room, messages })) return 'stale'
  return 'open'
}

// 卡片只暴露当前可用动作；界面不再各自判断。
export const cardActionsOf = ({ kind, state }) => {
  if (kind === 'question' && state === 'open') return ['answer']
  if (kind === 'approval' && state === APPROVAL_STATE.pending) return ['allow', 'deny']
  return []
}
