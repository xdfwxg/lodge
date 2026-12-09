// 工作副本的公共机制：磁盘余量、端口分配、房间短名和成员清理。
// git / plain 只在“怎么建、怎么删”上不同；这些数字和命名各写一份迟早会漂。
import { existsSync, mkdirSync, statfsSync } from 'node:fs'
import { resolve } from 'node:path'
import { chooseFreePort } from './ports.js'
import { isWithin } from './paths.js'

export const diskMinMb = () => Number(process.env.CREW_DISK_MIN_FREE_MB ?? 512)

export const ensureDiskSpace = path => {
  const min = diskMinMb()
  if (!Number.isFinite(min) || min <= 0) return
  try {
    mkdirSync(path, { recursive: true })
  } catch {
    return
  }
  let free
  try {
    const stat = statfsSync(path)
    free = stat.bavail * stat.bsize
  } catch {
    return
  }
  if (free < min * 1024 * 1024) {
    throw new Error(`磁盘可用空间不足：至少需要 ${min}MB，当前 ${Math.round(free / 1024 / 1024)}MB`)
  }
}

export const portBase = () => {
  const value = Number(process.env.CREW_WORKTREE_PORT_BASE ?? 4100)
  return Number.isFinite(value) ? value : 4100
}

export const portOffset = short => {
  let hash = 0
  for (const char of short) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return (hash % 40) * 10
}

// prepareRoom 里一次分完所有成员的端口：从同一个起点往后找，绝不撞号。
export const portAllocator = start => {
  let nextPort = start
  return () => {
    const chosen = chooseFreePort(nextPort)
    nextPort = chosen.next
    return chosen.port
  }
}

export const roomShort = room => String(room?.id ?? '').replace(/^room-/, '') || 'room'

export const nextMemberPort = room => {
  const used = Object.values(room?.ports ?? {}).filter(value => Number.isFinite(value))
  const start = used.length === 0 ? portBase() + portOffset(roomShort(room)) : Math.max(...used) + 10
  return chooseFreePort(start).port
}

// 完成/停止后清掉非交付成员工作区；保留房间交付目录。remove 返回是否真的删掉。
export const pruneMemberCopies = ({ room, root, remove }) => {
  const keep = typeof room.repoPath === 'string' && room.repoPath !== '' ? resolve(room.repoPath) : null
  const pruned = new Set(room.prunedMembers ?? [])
  for (const [member, path] of Object.entries(room.worktrees ?? {})) {
    if (typeof path !== 'string' || path === '') continue
    const target = resolve(path)
    if (!isWithin(root, target)) continue
    if (keep !== null && target === keep) continue
    if (pruned.has(member)) continue
    if (!existsSync(target)) {
      pruned.add(member)
      continue
    }
    if (remove(target, room) === true) pruned.add(member)
  }
  return [...pruned]
}

// 房间要清理的工作副本：成员副本加上集成目录。
export const workspaceItemsOf = workspaces => [
  ...Object.values(workspaces?.members ?? {}),
  ...(workspaces?.integration === undefined || workspaces?.integration === null ? [] : [workspaces.integration]),
]
