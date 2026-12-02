import * as log from '../../../log.js'
import { ROOM_STATE } from '../../../../../shared/states.js'
import { workspaceOf } from '../runtime/workspace.js'
import { copyHealth, restoreCopy } from '../../../workspace/copies.js'

// 对账器：只对结构事实——工作副本还在不在、能不能打开。
// 存活与卡住归监督面；这里不再按时间判断“有没有人在动”，也不替人做决定或自动返工。
// 真房三次失败都是这一条缺席：盘上的副本坏了，房间却还在等它交结果。

// 工作副本还在不在、还能不能用：判断和修复都归副本生命周期（workspace/copies.js），
// 对账器只问一句“现在是什么状态”，不自己实现探活和重建。
const probeWorktree = (room, path) => copyHealth({ workspace: workspaceOf(room), path })

// 能重建的只有派生副本（验收员）：执行官的工作副本里可能还有没交回的活，坏了只报不删。
const repairableBy = member => member?.roleKind === 'verifier' || member?.role === 'verifier'

const repairVerifierCopy = (room, path) =>
  restoreCopy({ workspace: workspaceOf(room), room, path }) === 'ok'

const memberLabel = (room, memberId) => {
  const member = (room.members ?? []).find(item => item.id === memberId)
  return typeof member?.name === 'string' && member.name !== '' ? member.name : '成员'
}

// 只回答“哪个成员的副本坏了”，怎么说不在这里拼。
export const reconcileRoom = ({
  room,
  probe = probeWorktree,
}) => {
  if (room?.roomType !== 'studio' || room?.state !== ROOM_STATE.active) {
    return { copies: [] }
  }
  return {
    copies: Object.entries(room.worktrees ?? {})
      .map(([memberId, path]) => ({ memberId, path, state: probe(room, path) }))
      .filter(item => item.state === 'missing' || item.state === 'broken'),
  }
}

export const createReconciler = ({
  store,
  probe = probeWorktree,
  repair = repairVerifierCopy,
  warn = message => log.warn(message),
} = {}) => {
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
      const result = reconcileRoom({ room, probe })
      if (result.copies.length === 0) {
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
      const reason = found.at(-1)?.reason
      if (reason !== undefined) warn(`[state] ${room.id}: ${reason}`)
    }
    return found
  }

  return { audit, reported }
}
