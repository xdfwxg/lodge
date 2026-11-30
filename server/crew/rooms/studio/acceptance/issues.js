import { stageStatusOf } from '../../../../../shared/room-status.js'
import { slowStepTextOf } from '../../../../../shared/step-time.js'
import { ISSUE_STATE, STAGE_STATUS } from '../../../../../shared/states.js'

const ISSUE_STATE_OF = Object.freeze({
  active: ISSUE_STATE.in_progress,
  pending: ISSUE_STATE.todo,
  passed: ISSUE_STATE.done,
  blocked: ISSUE_STATE.blocked,
  waiting: ISSUE_STATE.blocked,
})

export const studioIssuesOf = room => (room.stages ?? []).map((stage, index) => {
  const status = stageStatusOf(room, index)
  return {
    id: `stage-${index}`,
    kind: 'stage',
    title: stage.title,
    state: ISSUE_STATE_OF[status] ?? ISSUE_STATE.todo,
    stage: index,
    deliverable: stage.deliverable ?? '',
    ownerIds: Array.isArray(stage.assignees) ? stage.assignees : [],
    blockers: status === STAGE_STATUS.blocked
      ? [room.mergeConflict?.stage === index ? '合并冲突等你处理' : '这一步卡住了，等你处理']
      : status === STAGE_STATUS.waiting ? ['等你处理'] : [],
  }
})

const count = (messages, kind) => messages.filter(message => message.kind === kind).length

const latestText = (messages, kind) => [...messages]
  .reverse()
  .find(message => message.kind === kind && typeof message.text === 'string' && message.text.trim() !== '')
  ?.text.trim() ?? ''

export const studioRetroOf = (room, messages = []) => {
  const items = []
  const reworks = count(messages, 'rework')
  if (reworks > 0) {
    const reason = latestText(messages, 'rework')
    items.push({
      kind: 'rework',
      text: `重做 ${reworks} 次${reason === '' ? '' : `：${reason}`}`,
      suggestion: '把交付物和目标说得更具体，或让验收员更早看到证据。',
    })
  }
  const timeouts = count(messages, 'review_timeout')
  if (timeouts > 0) {
    items.push({
      kind: 'timeout',
      text: `复核超时 ${timeouts} 次`,
      suggestion: '给复核留更明确的证据入口，或把阶段拆小。',
    })
  }
  // 被边界挡下的事不再只写不读：收盘时说清挡了几次、挡在哪一步，放宽要有据可查。
  const frictions = Array.isArray(room?.frictions) ? room.frictions : []
  if (frictions.length > 0) {
    const stages = [...new Set(frictions
      .map(item => (Number.isInteger(item?.stage) ? item.stage + 1 : null))
      .filter(step => step !== null))]
    const where = stages.length === 0 ? '' : `（第 ${stages.join('、')} 步）`
    items.push({
      kind: 'friction',
      text: `有 ${frictions.length} 次碰到了不该动的东西${where}`,
      suggestion: '看一眼是哪几次；确实该动再放宽。',
    })
  }
  // 慢在哪：只报超过两分钟的那一步和占比最大的角色；快的一步不解释自己。
  const slow = slowStepTextOf({ stages: room?.stages ?? [], times: room?.stageTimes ?? [] })
  if (slow !== '') {
    items.push({ kind: 'time', text: slow, suggestion: '' })
  }
  const trimmed = items.slice(0, 3)
  return {
    mode: 'studio',
    items: trimmed,
    summary: trimmed.length === 0 ? '这次没有明显摩擦' : trimmed.map(item => item.text).join('；'),
  }
}
