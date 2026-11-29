import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { changedFilesOf, readChangedContents, restoreWorktree, revertPaths, snapshotWorktrees } from './git.js'

// 成员 shell 的工作副本边界：一个人说话时，别人的工作树应当保持原样。
// 沙箱之外的第二道网：每回合收结果时对账，越界改动退回，并留下一条系统消息。
// 基线在**每回合结束后**重拍（turn-capture），不是只在开阶段/发起复核时拍——
// 否则执行官返工一轮之后，规划师那几秒的回合会拿旧快照比，把执行官的改动算成越界。
// 它挡不住家目录和房间之外的绝对路径，只守住房间自己的工作树。
const baselines = new Map()

const snapshotWithChanges = room => {
  const entries = snapshotWorktrees(room)
  for (const entry of entries.values()) {
    entry.changes = changedFilesOf(entry.path)
    entry.contents = readChangedContents(entry.path, [...entry.changes.keys()])
  }
  return entries
}

export const beginWriteGuard = room => {
  if (room?.workspace?.provider !== 'git') return
  const entries = snapshotWithChanges(room)
  if (entries.size > 0) baselines.set(room.id, entries)
}

export const resetWriteGuard = roomId => {
  baselines.delete(roomId)
}

// 规划师和验收员只读：他们的副本和别人的副本都不该留下改动。
export const isReadOnlyRole = (room, memberId) => (room?.members ?? []).some(member => (
  member.id === memberId && (
    member.roleKind === 'planner' ||
    member.roleKind === 'verifier' ||
    member.role === 'lead'
  )
))

// 只读角色改了别人的工作树、又因为对方本来有改动而退不回去：这一轮不能继续，交给人。
// 自己的副本里写临时文件不算越界：那些文件不进交付，回合后能清掉就清，清不掉也不该拦停。
export const unreturnedReadOnlyViolations = ({ room, memberId, violations }) => (
  isReadOnlyRole(room, memberId)
    ? (Array.isArray(violations) ? violations : []).filter(item => item.memberId !== memberId && item.reverted !== true)
    : []
)

// 只对账“别人”的工作树；当前说话人的改动是本职，下一回合会连同基线一起更新。
// 并行派发时别人的树本来就在变，跨人对账会把队友的正常改动算成越界；这时只看说话人自己的树。
export const guardTurn = (room, actingMemberId, { others = true } = {}) => {
  if (room?.workspace?.provider !== 'git') return []
  const current = snapshotWorktrees(room)
  if (current.size === 0) return []
  const baseline = baselines.get(room.id)
  if (baseline === undefined) {
    baselines.set(room.id, snapshotWithChanges(room))
    return []
  }
  const violations = []
  for (const [memberId, now] of current) {
    // 规划师和验收员的副本只读；即使这一回合说话的是他们，也不能把改动留在里面。
    if (memberId === actingMemberId && !isReadOnlyRole(room, memberId)) continue
    if (!others && memberId !== actingMemberId) continue
    const before = baseline.get(memberId)
    if (before === undefined) continue
    if (now.head === before.head && now.status === before.status) continue
    let reverted = false
    if (before.status === '' && now.head === before.head) {
      // 对手副本本来是干净的：整树退回最省事。
      try {
        restoreWorktree(now.path, before.head)
        reverted = true
      } catch {}
    } else {
      // 对方副本本来就有未提交的改动：只退这一回合多出来的那几处，
      // 它自己没提交的版本按基线内容原样写回去。分不清（内容没收下、写回失败）才交给人。
      reverted = revertTouchedPaths({ now, before })
    }
    violations.push({
      memberId,
      path: now.path,
      files: now.status.split('\n').filter(Boolean).slice(0, 20),
      reverted,
    })
  }
  baselines.set(room.id, snapshotWithChanges(room))
  return violations
}

// 只回退“和基线不一样”的文件：基线里有内容的写回内容，基线里没有的按未跟踪/HEAD 处理。
const revertTouchedPaths = ({ now, before }) => {
  const currentChanges = changedFilesOf(now.path)
  const touched = [...currentChanges.entries()]
    .filter(([file, hash]) => {
      const old = before.changes?.get(file)
      return old === undefined || old !== hash
    })
    .map(([file]) => file)
  if (touched.length === 0) return true
  let ok = true
  const checkout = []
  for (const file of touched) {
    const content = before.contents?.get(file)
    if (content !== undefined) {
      try {
        writeFileSync(join(now.path, file), content)
      } catch {
        ok = false
      }
      continue
    }
    // 基线里本来就有这个改动、但内容没收下（太大/读不了）：不知道原来是什么，交给人。
    if (before.changes?.has(file)) {
      ok = false
      continue
    }
    checkout.push(file)
  }
  if (checkout.length > 0) {
    const result = revertPaths({ path: now.path, files: checkout })
    if (result.failed.length > 0) ok = false
  }
  return ok
}
