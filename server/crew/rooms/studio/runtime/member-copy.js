// 一位成员的副本重置到这一拍正在审的候选提交。验收员每回合、规划师做交付决定前都用它：
// 判断必须看同一份产物，不能拿自己的旧副本当证据。
import { ensureCopyAt } from '../../../workspace/copies.js'
import { workspaceOf } from './workspace.js'

export const refreshMemberCopyAt = ({ store, roomId, memberId, evidenceId, workspace = null }) => {
  const room = store.readRoom(roomId)
  if (room === null) return false
  const path = room.worktrees?.[memberId]
  if (typeof path !== 'string' || path === '') return false
  const evidence = (store.readMessages(roomId) ?? []).find(message => message?.id === evidenceId) ?? null
  const candidate = evidence?.meta?.candidate
  const branch = typeof room.branch === 'string' && room.branch !== '' ? room.branch : room.primaryBranch
  const ref = typeof candidate === 'string' && candidate !== '' ? candidate : branch
  if (typeof ref !== 'string' || ref === '') return false
  ensureCopyAt({ workspace: workspace ?? workspaceOf(room), room, path, ref })
  return true
}
