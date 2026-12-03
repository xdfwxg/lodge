import { roleKindOf } from './roster.js'

// 房间成员只回答“有谁”：身份、职责、权限和工作区。身体能力从当前身体读取。
const kindOf = member => member?.roleKind ?? roleKindOf(member?.role)

export const memberOf = (room, id) => (
  (room?.members ?? []).find(member => member?.id === id) ?? null
)

// 基座的作者引用 → 房间成员 id。对不上返回 null；这是全仓唯一一份映射。
export const memberIdOfRef = (room, ref) => {
  if (typeof ref !== 'string' || ref === '') return null
  return (room?.members ?? []).find(member => member?.body?.ref === ref)?.id ?? null
}

// 聊天室里主持人不是成员：同一个作者引用先认主持人，再认成员。
export const chatPartyOfRef = (room, ref) => {
  if (typeof ref !== 'string' || ref === '') return null
  if (typeof room?.chatHost?.memberRef === 'string' && room.chatHost.memberRef === ref) return 'host'
  return memberIdOfRef(room, ref)
}

export const memberName = (room, id) => memberOf(room, id)?.name ?? id

export const leadMemberOf = room => {
  const chosen = memberOf(room, room?.leadMemberId)
  if (chosen !== null) return chosen
  return (room?.members ?? []).find(member => member?.role === 'lead')
    ?? (room?.members ?? [])[0]
    ?? null
}

// “这位是不是执行官”只有这一处判断（roleKind 优先，老数据退回 role）。
export const isExecutor = member => kindOf(member) === 'executor'

export const workerMembers = room => (room?.members ?? []).filter(isExecutor)

export const verifierMembers = room => (room?.members ?? []).filter(member => kindOf(member) === 'verifier')

export const workerIds = room => workerMembers(room).map(member => member.id)

export const verifierIds = room => verifierMembers(room).map(member => member.id)

export const memberLabelMap = room => Object.fromEntries(
  (room?.members ?? []).map(member => [member.id, member.name]),
)
