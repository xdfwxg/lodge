import { chatStatusOf, idleDelivered, roomStatusOf } from '../../../shared/room-status.js'
import { CHAT_STATUS } from '../../../shared/states.js'
import { stripAttachmentTags } from '../../../shared/attachments.js'
import { hasNeedsAction, needsAction } from '../needs.js'
import { CHAT_STATE_WORD, DELIVERED_WORD, ROOM_STATE_WORD, needWord } from '../room/status-words.js'

const lastAtOf = room => (room.messages ?? [])
  .reduce((max, message) => Math.max(max, message.ts ?? 0), 0) || room.completedAt || 0
const byRecent = list => [...list].sort((a, b) => lastAtOf(b) - lastAtOf(a))
export const deliveredOf = room => room.modeCapabilities?.stages === false ? false : idleDelivered(room)

const pad = value => String(value).padStart(2, '0')
const stampOf = ts => {
  if (!Number.isFinite(ts) || ts <= 0) return ''
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

// 名字来自目标，相似目标会撞名；只在撞名时补一行时间，平时不打扰。
export const roomStampOf = (rooms, room) => {
  const sameName = (rooms ?? []).filter(item => !item.archivedAt && item.name === room?.name)
  return sameName.length > 1 ? stampOf(lastAtOf(room)) : ''
}

// 一条列表：先放待处理的，再放最近、完成、归档。类型不是分区。
export const orderRooms = rooms => {
  const pending = []
  const recent = []
  const done = []
  const archived = []
  for (const room of rooms) {
    if (room.archivedAt) archived.push(room)
    else if (hasNeedsAction(room)) pending.push(room)
    else if (deliveredOf(room)) done.push(room)
    else recent.push(room)
  }
  return [...byRecent(pending), ...byRecent(recent), ...byRecent(done), ...byRecent(archived)]
}

export const SEARCH_MIN_ROOMS = 7

export const filterRooms = (rooms, query) => {
  const needle = query.trim().toLowerCase()
  if (needle === '') return rooms
  return rooms.filter(room => [
    room.name,
    stripAttachmentTags(room.goal),
    roomLabelOf(room),
    room.needsYou?.label,
  ].some(value => typeof value === 'string' && value.toLowerCase().includes(needle)))
}

export const toneOf = room => {
  if (room.archivedAt) return 'idle'
  if (room.state === 'paused') return 'waiting'
  if (room.state === 'stopped') return 'idle'
  if (chatStatusOf(room) === CHAT_STATUS.concluded) return 'waiting'
  if (room.needsYou?.kind === 'review') return 'review'
  if (room.needsYou?.kind === 'signoff' || room.needsYou?.kind === 'result') return 'done'
  if (room.needsYou?.kind === 'rework' || room.needsYou?.kind === 'merge' || room.needsYou?.kind === 'parallel') return 'alert'
  if (hasNeedsAction(room)) return 'waiting'
  if (deliveredOf(room)) return 'done'
  return room.live === true ? 'active' : 'idle'
}


// The row only shows a status word when the room needs you. Complete and live
// rooms stay quiet; the dot carries their state and the accessible label says it.
export const metaOf = room => {
  const needs = needsAction(room)
  return room.archivedAt || needs === null ? '' : needWord(needs.kind, 'row') ?? '待处理'
}

// 行上那一个可见的状态词：先人的待办，再结果/暂停/进行中；普通空闲不说话。
// 和 metaOf 分开：后者只回答“要不要你”，前者回答“这间房现在是什么样”。
export const rowStatusOf = room => {
  if (room?.archivedAt) return ''
  const needs = needsAction(room)
  if (needs !== null) return needWord(needs.kind, 'row') ?? '待处理'
  if (deliveredOf(room)) return DELIVERED_WORD
  if (room?.state === 'paused') return ROOM_STATE_WORD.paused
  if (room?.state === 'stopped') return ROOM_STATE_WORD.stopped
  if (room?.modeCapabilities?.stages === false) {
    const status = chatStatusOf(room)
    const key = status === CHAT_STATUS.thinking || status === CHAT_STATUS.discussing ? CHAT_STATUS.running : status
    return key === CHAT_STATUS.running ? CHAT_STATE_WORD.running : ''
  }
  return roomStatusOf(room) === 'active' ? ROOM_STATE_WORD.active : ''
}

const stateLabelOf = room => {
  // 房型状态只查一次（roomStatusOf / chatStatusOf），词从共享词表转出。
  if (room?.modeCapabilities?.stages === false) {
    const status = chatStatusOf(room)
    // 正在想、正在讨论都算同一句“正在聊”。
    const key = status === CHAT_STATUS.thinking || status === CHAT_STATUS.discussing ? CHAT_STATUS.running : status
    return CHAT_STATE_WORD[key] ?? CHAT_STATE_WORD.idle
  }
  if (deliveredOf(room)) return DELIVERED_WORD
  return ROOM_STATE_WORD[roomStatusOf(room)] ?? ''
}

// 可达名称：名称 + 状态 + 未读 + needsYou 文案，rail 态不依赖颜色也能读出来。
export const roomLabelOf = room => {
  const meta = metaOf(room)
  const parts = [room?.name ?? '房间']
  if (meta !== '') {
    parts.push(meta)
  } else {
    const state = stateLabelOf(room)
    if (state !== '') parts.push(state)
  }
  if (room?.chatUnread === true) parts.push('有新消息')
  const needs = needsAction(room)
  if (needs?.label && needs.label !== meta) parts.push(needs.label)
  return parts.join('，')
}
