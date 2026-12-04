import { COMMAND_BY, commandRefusal } from '../../../../../shared/studio-commands.js'
import { ROOM_STATE, STAGE_STATE } from '../../../../../shared/states.js'
import { gateFor } from '../acceptance/gates.js'

// 重试 / 重做 / 退回 这三条命令先在这里判断：能不能做、发什么消息、清哪些状态。
// 真正写库、关交接、叫醒成员由 runtime 执行。
const refusal = result => (result === null ? null : { ok: false, code: result.code, text: result.text })

const busy = room => (Array.isArray(room?.busyMembers) && room.busyMembers.length > 0)
  ? { ok: false, code: 'conflict', text: '房间还有回合在跑；先等这一回合结束' }
  : null

const reviewBusy = value => value === true
  ? { ok: false, code: 'conflict', text: '验收员还在看，等结论出来再继续' }
  : null

export const decideAccept = ({
  room,
  body = {},
  messages = [],
  evidence = null,
} = {}) => {
  const index = Number(body.stage)
  const by = body.by === 'system' ? 'system' : 'you'
  const auto = body.auto === true
  const allowHumanRelease = body.humanRelease === true && body.by !== 'system'
  const target = room?.stages?.[index]
  if (target !== undefined && target.state === STAGE_STATE.passed) {
    const allPassed = room.stages.length > 0 && room.stages.every(stage => stage.state === STAGE_STATE.passed)
    const roundOpen = room.workRound?.status === 'active'
    return allPassed && roundOpen ? { ok: true, action: 'complete' } : { ok: true, action: 'return' }
  }
  const blocked = refusal(commandRefusal({
    command: 'accept',
    room,
    by: body.by === 'system' ? COMMAND_BY.SYSTEM : COMMAND_BY.YOU,
    stageIndex: index,
  }))
  if (blocked !== null) return blocked
  const gate = gateFor(room, index, messages, evidence, { allowHumanRelease })
  if (gate.ok !== true) {
    return {
      ok: false,
      code: gate.reason,
      text: gate.error,
      ...(Array.isArray(gate.blockers) ? { blockers: gate.blockers } : {}),
    }
  }
  return { ok: true, action: 'accept', index, by, auto, gate }
}

export const decideRetry = ({
  room,
  body = {},
  branchMemberIds = [],
  at = 0,
} = {}) => {
  const note = typeof body.note === 'string' && body.note.trim() !== ''
    ? body.note.trim().slice(0, 2000)
    : '按当前目标再试一次。'
  const memberId = typeof body.memberId === 'string' ? body.memberId.trim() : ''
  if (memberId === '') return { ok: true, action: 'rework', note }
  const index = Number(body.stage)
  const blocked = refusal(commandRefusal({ command: 'retry', room, by: COMMAND_BY.YOU, stageIndex: index }))
  if (blocked !== null) return blocked
  const roomBusy = busy(room)
  if (roomBusy !== null) return roomBusy
  if (!branchMemberIds.includes(memberId)) {
    return { ok: false, code: 'invalid', text: '这个成员没有这一步的分支' }
  }
  return {
    ok: true,
    action: 'retry',
    index,
    memberId,
    note,
    message: {
      kind: 'rework',
      authorId: 'you',
      text: note,
      meta: { stage: index, source: 'retry', memberId, requestedAt: at },
    },
    context: { stage: index, text: note, source: 'retry' },
  }
}

export const decideRework = ({
  room,
  body = {},
  reviewBusy: reviewIsBusy = false,
  at = 0,
} = {}) => {
  const index = Number(body.stage)
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 2000) : ''
  const blocked = refusal(commandRefusal({ command: 'rework', room, by: COMMAND_BY.YOU, stageIndex: index }))
  if (blocked !== null) return blocked
  const roomBusy = busy(room)
  if (roomBusy !== null) return roomBusy
  const reviewerBusy = reviewBusy(reviewIsBusy)
  if (reviewerBusy !== null) return reviewerBusy
  if (room.stages?.[index]?.state !== STAGE_STATE.active) {
    return { ok: false, code: 'conflict', text: '这一步的状态变了，再试一次' }
  }
  const auto = note === ''
  return {
    ok: true,
    action: 'rework',
    index,
    note,
    auto,
    message: {
      kind: 'rework',
      authorId: 'you',
      text: auto ? '你让这一步重新做了一遍。' : note,
      meta: { stage: index, source: 'human', requestedAt: at, ...(auto ? { auto: true } : {}) },
    },
    context: { stage: index, text: note, source: 'rework' },
  }
}

export const decideRewind = ({
  room,
  body = {},
  allowBusy = false,
  reviewBusy: reviewIsBusy = false,
  at = 0,
} = {}) => {
  const index = Number(body.stage)
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 4000) : ''
  const blocked = refusal(commandRefusal({ command: 'rewind', room, by: COMMAND_BY.YOU, stageIndex: index }))
  if (blocked !== null) return blocked
  // 对齐是方案的收口，不是可重做的工作步：退回它以后没人会再提交方案（一轮只收一次 plan），
  // 房间会停在那里（真房：规划师退回对齐后 183 秒没人推进）。
  if (index === 0 && room?.stages?.[0]?.spine === true && room.stages[0].kind === 'decision') {
    return { ok: false, code: 'conflict', text: '对齐已经定稿，不能退回；要重做请退回工作步骤。' }
  }
  if (allowBusy !== true) {
    const roomBusy = busy(room)
    if (roomBusy !== null) return roomBusy
  }
  const reviewerBusy = reviewBusy(reviewIsBusy)
  if (reviewerBusy !== null) return reviewerBusy
  if (note === '') return { ok: false, code: 'invalid', text: '写一句要补的上下文，或要改什么' }
  if (room.stages?.[index]?.state === STAGE_STATE.pending) {
    return { ok: false, code: 'conflict', text: '这一步的状态变了，再试一次' }
  }
  const wasDelivered = room.state === ROOM_STATE.idle
  return {
    ok: true,
    action: 'rewind',
    index,
    note,
    wasDelivered,
    message: {
      kind: 'rework',
      authorId: 'you',
      text: note,
      meta: { stage: index, source: 'rewind', requestedAt: at },
    },
    context: { stage: index, text: note, source: 'rewind' },
    laterMessages: Array.from(
      { length: Math.max(0, (room.stages?.length ?? 0) - index - 1) },
      (_, offset) => ({
        kind: 'rework',
        authorId: 'system',
        text: '前面重做了，这一步要重新来。',
        meta: { stage: index + offset + 1, source: 'rewind' },
      }),
    ),
  }
}
