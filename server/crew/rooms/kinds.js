import { handoffBriefGoalText } from '../../../shared/handoff-brief.js'
import { chatKind } from './chat/kind.js'
import { studioKind } from './studio/runtime/kind.js'

export const roomKinds = [studioKind, chatKind]

// 会话范围是产品给基座的不透明串：一次活一个会话，换活就换串。
// 工作室按工作回合（重开、退回会递增 epoch）；聊天室按讨论轮。
// 串变了，基座就不会再续旧会话；串没变，回合内的返工还接着上一回合的上下文。
export const sessionScopeOf = room => {
  if (room === null || typeof room !== 'object') return ''
  if (room.roomType === 'studio') {
    const id = typeof room.workRound?.id === 'string' ? room.workRound.id : ''
    if (id === '') return ''
    const epoch = Math.max(0, Math.trunc(Number(room.workRound?.sessionEpoch) || 0))
    return `studio:${id}:${epoch}`
  }
  if (room.roomType === 'chat') {
    const round = Math.max(0, Math.trunc(Number(room.chat?.round) || 0))
    return `chat:${round}`
  }
  return ''
}

// 基座房间公告：建房和换身体都要生成同一份，不各写一遍。
export const roomBulletin = (goal, handoffBrief = null) => {
  const text = handoffBriefGoalText(handoffBrief)
  const briefSection = text === '' ? '' : `\n交接简报：\n${text}`
  return `目标：${goal}${briefSection}`
}

// 两种窄接口：建房/能力只拿 mode，消息投影/注意力只拿 presentation。
const MODE_KEYS = [
  'id', 'owns', 'memberRole', 'memberSoul', 'memberPrompt', 'validateRoster', 'supportsMemberAdd', 'supportsMemberRemove', 'allowsHostOnly', 'busyNow', 'demoMessage', 'resolvePlan',
  'requiresGate', 'evaluateGate', 'supportsDelivery',
  'leadMemberIdOf', 'record', 'chatMembersOf',
  'initialMessages', 'provisionExtra', 'start', 'approvalReadOnly',
]
const PRESENTATION_KEYS = [
  'filterMessages', 'hideActivity', 'hiddenMessageOf', 'acceptsDelta', 'stopOf',
  'refresh', 'projectWork', 'deliveryOf', 'membersOf',
  'hostOf', 'speakerOf', 'issuesOf', 'retroOf',
]
// 生命周期钩子会改房间状态，和只读投影分开；presentation 不拿 store。
const LIFECYCLE_KEYS = ['markMemberFailure']

const pick = (source, keys) => Object.fromEntries(keys.map(key => [key, source[key]]))
const views = new Map(roomKinds.map(kind => [kind, {
  mode: pick(kind, MODE_KEYS),
  presentation: pick(kind, PRESENTATION_KEYS),
  lifecycle: pick(kind, LIFECYCLE_KEYS),
}]))

const kindForType = typeId => roomKinds.find(kind => kind.owns(typeId)) ?? null

// 房型注册表只认本层策略；room-types 目录只放纯描述符。
export const resolveRoomType = value => {
  if (value === undefined || value === null || value === '') return studioKind.type
  return roomKinds.find(kind => kind.owns(value))?.type ?? null
}

export const capabilitiesFor = typeId => resolveRoomType(typeId)?.capabilities ?? null

export const listRoomTypes = () => roomKinds.map(kind => ({
  id: kind.type.id,
  name: kind.type.name,
  description: kind.type.description,
  defaultVerify: kind.type.defaultVerify,
  defaultMembers: kind.type.defaultMembers,
  readOnly: kind.type.readOnly === true,
  autoStart: kind.type.autoStart,
  singleDirectory: kind.type.singleDirectory === true,
}))

// 没写房型的内部记录按工作室处理；未知房型返回 null，由调用方拒绝。
const kindOfRoom = room => {
  const resolved = resolveRoomType(room?.roomType)
  return resolved === null ? null : kindForType(resolved.id)
}

export const roomModeForType = typeId => {
  const kind = kindForType(typeId)
  return kind === null ? null : views.get(kind).mode
}

export const roomModeOfRoom = room => {
  const kind = kindOfRoom(room)
  return kind === null ? null : views.get(kind).mode
}

export const roomPresentationOfRoom = room => {
  const kind = kindOfRoom(room)
  return kind === null ? null : views.get(kind).presentation
}

export const roomLifecycleOfRoom = room => {
  const kind = kindOfRoom(room)
  return kind === null ? null : views.get(kind).lifecycle
}

