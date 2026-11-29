import * as log from '../../../log.js'
import { existsSync } from 'node:fs'
import { ROOM_STATE } from '../../../../../shared/states.js'
import { lostAssignmentOf } from '../../../in-flight.js'
import { stuckDeliverableStage } from '../runtime/state-guard.js'
import { workspaceOf } from '../runtime/workspace.js'

// 对账器：平台的账（assignments、worktrees、阶段状态）只是平台自己的声明，世界另有一份事实。
// 每 60 秒把两边对一遍——不是拿账本对账本：
//   1. “在做”的交接：基座里这一位有没有回合、成员最近有没有动静（lostAssignmentOf 读的是这两样）；
//   2. 工作副本：盘上的目录和 git 还打不打得开（复核副本是派生状态，坏了就地重建）；
//   3. 兜底：阶段在做、没有活、也没人等 → 这一步停住了。
// 只写事实和一句人话；不替人做决定，也不自动返工。
// 真房三次失败都是这一条缺席：账本说在做，世界没有，没人核对，房间一直显示进行中。

// 工作副本还在不在、还能不能用。只有 provider 知道怎么判（git 的事都在 provider 里）；
// provider 不提供，就退到“目录在不在”这一条世界事实。
const probeWorktree = (room, path) => {
  if (typeof path !== 'string' || path === '') return 'skip'
  const workspace = workspaceOf(room)
  if (typeof workspace.probeWorktree === 'function') return workspace.probeWorktree({ path })
  return existsSync(path) ? 'ok' : 'missing'
}

// 能重建的只有派生副本（验收员）：执行官的工作副本里可能还有没交回的活，坏了只报不删。
const repairableBy = member => member?.roleKind === 'verifier' || member?.role === 'verifier'

const repairVerifierCopy = (room, path) => {
  const workspace = workspaceOf(room)
  if (typeof workspace.repairReviewCopy !== 'function') return false
  const source = typeof room.sourceRepo === 'string' && room.sourceRepo !== '' ? room.sourceRepo : ''
  return workspace.repairReviewCopy({ path, source }) === true
}

const memberLabel = (room, memberId) => {
  const member = (room.members ?? []).find(item => item.id === memberId)
  return typeof member?.name === 'string' && member.name !== '' ? member.name : '成员'
}

// 只回答“哪个成员、因为什么”，怎么说不在这里拼——房间消息只写一句人话。
export const reconcileRoom = ({
  room,
  assignments = [],
  messages = [],
  now = Date.now(),
  idleMs = 120_000,
  probe = probeWorktree,
}) => {
  if (room?.roomType !== 'studio' || room?.state !== ROOM_STATE.active) {
    return { lost: null, copies: [], stalledStage: null }
  }
  const open = assignments.filter(item => ['created', 'sent', 'working'].includes(item?.status))
  const lost = lostAssignmentOf({ ...room, assignments: open }, messages, now)
  // 丢了的那一拍不算“在做”：后面判“这一步有没有人管”时把它排除掉。
  const live = assignments.filter(item => lost === null || item.id !== lost.id)
  return {
    lost,
    copies: Object.entries(room.worktrees ?? {})
      .map(([memberId, path]) => ({ memberId, path, state: probe(room, path) }))
      .filter(item => item.state === 'missing' || item.state === 'broken'),
    stalledStage: lost === null
      ? stuckDeliverableStage({ ...room, assignments: live }, { now, idleMs })
      : null,
  }
}

export const createReconciler = ({
  store,
  now = () => Date.now(),
  idleMs = 120_000,
  probe = probeWorktree,
  repair = repairVerifierCopy,
  warn = message => log.warn(message),
} = {}) => {
  // 同一段问题只报一次；房间恢复正常后再出问题，可以再报。
  const reported = new Set()

  const once = (key, act) => {
    if (reported.has(key)) return
    reported.add(key)
    act()
  }

  const audit = () => {
    const found = []
    for (const room of store.readRooms()) {
      if (room?.roomType !== 'studio' || room?.state !== ROOM_STATE.active) continue
      const assignments = [
        ...(Array.isArray(room.assignments) ? room.assignments : []),
        ...(store.readAssignments?.(room.id, { limit: 200 }) ?? []),
      ]
      const result = reconcileRoom({
        room,
        assignments,
        messages: store.readMessages?.(room.id) ?? [],
        now: now(),
        idleMs,
        probe,
      })
      const healthy = result.lost === null && result.copies.length === 0 && result.stalledStage === null
      if (healthy) {
        for (const key of [...reported]) {
          if (key.startsWith(`${room.id}:`)) reported.delete(key)
        }
        continue
      }
      for (const item of result.copies) {
        const key = `${room.id}:copy:${item.memberId}:${item.state}`
        const member = (room.members ?? []).find(member => member.id === item.memberId)
        const repairable = repairableBy(member)
        once(key, () => {
          const repaired = repairable && repair(room, item.path) === true
          store.appendEvent?.(room.id, repaired ? 'state.repaired' : 'state.violation', {
            reason: 'worktree',
            memberId: item.memberId,
            state: item.state,
            repaired,
          })
          store.appendMessage?.(room.id, {
            kind: 'system',
            text: repaired
              ? `${memberLabel(room, item.memberId)}的复核副本坏了，平台已经按仓库重建了一份。`
              : `${memberLabel(room, item.memberId)}的工作副本打不开了；这一步先停，等你处理。`,
            meta: { kind: repaired ? 'stall_repaired' : 'stall', memberId: item.memberId },
          })
          found.push({ roomId: room.id, reason: 'worktree', memberId: item.memberId, repaired })
        })
      }
      if (result.lost !== null) {
        const key = `${room.id}:lost:${result.lost.id}`
        once(key, () => {
          store.appendEvent?.(room.id, 'state.violation', {
            reason: 'lost-handoff',
            stage: result.lost.stageIndex,
            memberId: result.lost.toMemberId,
            assignmentId: result.lost.id,
          })
          store.appendMessage?.(room.id, {
            kind: 'system',
            text: `第 ${(result.lost.stageIndex ?? 0) + 1} 步停住了：交给${memberLabel(room, result.lost.toMemberId)}的活两分钟没有动静。`,
            meta: { kind: 'stall', stage: result.lost.stageIndex },
          })
          found.push({ roomId: room.id, reason: 'lost-handoff' })
        })
      }
      if (result.stalledStage !== null) {
        const key = `${room.id}:stalled:${result.stalledStage}`
        once(key, () => {
          store.appendEvent?.(room.id, 'state.violation', {
            reason: 'stalled-stage',
            stage: result.stalledStage,
          })
          store.appendMessage?.(room.id, {
            kind: 'system',
            text: `第 ${result.stalledStage + 1} 步停住了：没有在跑的回合，也没有等着的交接。可以点重做，或告诉我下一步做什么。`,
            meta: { kind: 'stall', stage: result.stalledStage },
          })
          found.push({ roomId: room.id, reason: 'stalled-stage' })
        })
      }
      const reason = found.at(-1)?.reason
      if (reason !== undefined) warn(`[state] ${room.id}: ${reason}`)
    }
    return found
  }

  return { audit, reported }
}
